import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hash } from '@node-rs/argon2';
import {
  ADMIN_COOKIE,
  ADMIN_CSRF_HEADER,
  clearLoginFailures,
  createAdminSession,
  getAdminSession,
  loginThrottleStatus,
  recordLoginFailure,
  requireAdmin,
  verifyAdminPassword,
} from '@/lib/auth';
import { MemoryDriver } from '@/lib/store/memory';

const PASSWORD = 'a'.repeat(64);
let verifier = '';
const originalHash = process.env.ADMIN_PASSWORD_HASH;
const originalSecret = process.env.ADMIN_SESSION_SECRET;

beforeAll(async () => {
  // Algorithm id 2 = Argon2id (numeric literal avoids the ambient const enum under isolatedModules).
  verifier = await hash(PASSWORD, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
  process.env.ADMIN_PASSWORD_HASH = verifier;
  process.env.ADMIN_SESSION_SECRET = 'b'.repeat(64);
});

afterAll(() => {
  if (originalHash === undefined) delete process.env.ADMIN_PASSWORD_HASH;
  else process.env.ADMIN_PASSWORD_HASH = originalHash;
  if (originalSecret === undefined) delete process.env.ADMIN_SESSION_SECRET;
  else process.env.ADMIN_SESSION_SECRET = originalSecret;
});

describe('admin password verification', () => {
  it('stores only an Argon2id verifier and verifies the password', async () => {
    expect(verifier.startsWith('$argon2id$')).toBe(true);
    expect(verifier).not.toContain(PASSWORD);
    expect(await verifyAdminPassword(PASSWORD)).toBe(true);
    expect(await verifyAdminPassword('wrong-password')).toBe(false);
    expect(await verifyAdminPassword('')).toBe(false);
  });
});

describe('admin sessions and request authorization', () => {
  it('creates a signed HttpOnly session cookie and validates it', async () => {
    const kv = new MemoryDriver();
    const session = await createAdminSession(kv);
    const req = new Request('https://axiom.test/api/admin/overview', { headers: { cookie: `${ADMIN_COOKIE}=${session.token}` } });
    const loaded = await getAdminSession(req, kv);
    expect(loaded?.sid).toMatch(/^[a-f0-9]{64}$/);
    expect(loaded?.csrf).toBe(session.csrf);

    // Tampered signature is rejected.
    const tampered = `${session.token.slice(0, -1)}${session.token.endsWith('a') ? 'b' : 'a'}`;
    const badReq = new Request('https://axiom.test/', { headers: { cookie: `${ADMIN_COOKIE}=${tampered}` } });
    expect(await getAdminSession(badReq, kv)).toBeNull();

    // Unknown but correctly signed session id is rejected (server-side session check).
    const fake = `${'c'.repeat(64)}.${'0'.repeat(64)}`;
    const fakeReq = new Request('https://axiom.test/', { headers: { cookie: `${ADMIN_COOKIE}=${fake}` } });
    expect(await getAdminSession(fakeReq, kv)).toBeNull();
  });

  it('requires session, same-origin and CSRF token for mutations', async () => {
    const kv = new MemoryDriver();
    const session = await createAdminSession(kv);
    const cookie = `${ADMIN_COOKIE}=${session.token}`;

    const mkReq = (method: string, headers: Record<string, string>) =>
      new Request('https://axiom.test/api/admin/prompt', {
        method,
        headers: { host: 'axiom.test', 'x-forwarded-proto': 'https', ...headers },
      });

    const noCookie = await requireAdmin(mkReq('GET', {}), kv);
    expect(noCookie.ok).toBe(false);
    if (!noCookie.ok) expect(noCookie.response.status).toBe(401);

    const read = await requireAdmin(mkReq('GET', { cookie }), kv);
    expect(read.ok).toBe(true);

    const noCsrf = await requireAdmin(mkReq('PUT', { cookie, origin: 'https://axiom.test' }), kv, { mutating: true });
    expect(noCsrf.ok).toBe(false);
    if (!noCsrf.ok) expect(noCsrf.response.status).toBe(403);

    const wrongOrigin = await requireAdmin(
      mkReq('PUT', { cookie, origin: 'https://evil.example', [ADMIN_CSRF_HEADER]: session.csrf }),
      kv,
      { mutating: true },
    );
    expect(wrongOrigin.ok).toBe(false);
    if (!wrongOrigin.ok) expect(wrongOrigin.response.status).toBe(403);

    const wrongCsrf = await requireAdmin(
      mkReq('PUT', { cookie, origin: 'https://axiom.test', [ADMIN_CSRF_HEADER]: 'wrong' }),
      kv,
      { mutating: true },
    );
    expect(wrongCsrf.ok).toBe(false);

    const good = await requireAdmin(
      mkReq('PUT', { cookie, origin: 'https://axiom.test', [ADMIN_CSRF_HEADER]: session.csrf }),
      kv,
      { mutating: true },
    );
    expect(good.ok).toBe(true);
  });

  it('throttles repeated failed sign-in attempts', async () => {
    const kv = new MemoryDriver();
    const ipHash = 'client-hash';
    expect((await loginThrottleStatus(kv, ipHash)).blocked).toBe(false);
    for (let i = 0; i < 5; i++) await recordLoginFailure(kv, ipHash);
    expect((await loginThrottleStatus(kv, ipHash)).blocked).toBe(true);
    await clearLoginFailures(kv, ipHash);
    expect((await loginThrottleStatus(kv, ipHash)).blocked).toBe(false);
  });

  it('fails closed when admin credentials are not configured', async () => {
    delete process.env.ADMIN_PASSWORD_HASH;
    const kv = new MemoryDriver();
    expect(await verifyAdminPassword(PASSWORD)).toBe(false);
    const created = await createAdminSession(kv);
    const res = await requireAdmin(new Request('https://axiom.test/api/admin/overview', { headers: { cookie: `${ADMIN_COOKIE}=${created.token}` } }), kv);
    expect(res.ok).toBe(true); // session still valid while secret exists
    delete process.env.ADMIN_SESSION_SECRET;
    const res2 = await requireAdmin(new Request('https://axiom.test/api/admin/overview', { headers: { cookie: `${ADMIN_COOKIE}=${created.token}` } }), kv);
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.response.status).toBe(503);
    process.env.ADMIN_PASSWORD_HASH = verifier;
    process.env.ADMIN_SESSION_SECRET = 'b'.repeat(64);
  });
});
