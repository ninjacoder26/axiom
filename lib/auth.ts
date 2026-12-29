import crypto from 'node:crypto';
import { verify } from '@node-rs/argon2';
import { errorResponse, sameOrigin } from './http';
import { KEYS } from './keys';
import type { KVDriver } from './store/types';

export const ADMIN_COOKIE = 'axiom_admin';
export const ADMIN_CSRF_HEADER = 'x-csrf-token';

const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 5;
const MAX_FAILURES_GLOBAL = 40;
const DEFAULT_SESSION_MINUTES = 480;

export type AdminSession = { sid: string; csrf: string; expiresAt: number };

function sessionSecret(): string | null {
  const s = process.env.ADMIN_SESSION_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

export function sessionTtlSec(): number {
  const raw = Number(process.env.ADMIN_SESSION_TTL_MINUTES ?? DEFAULT_SESSION_MINUTES);
  const minutes = Number.isFinite(raw) ? Math.min(1440, Math.max(5, raw)) : DEFAULT_SESSION_MINUTES;
  return Math.round(minutes * 60);
}

function sign(sid: string, key: string): string {
  return crypto.createHmac('sha256', key).update(sid).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function adminConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD_HASH?.trim() && sessionSecret());
}

/** Verify a submitted password against the Argon2id verifier from the environment. */
export async function verifyAdminPassword(password: string): Promise<boolean> {
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (!hash || !hash.startsWith('$argon2')) return false;
  if (!password || password.length > 256) return false;
  try {
    return await verify(hash, password);
  } catch {
    return false;
  }
}

export async function createAdminSession(kv: KVDriver): Promise<{ token: string; csrf: string; maxAgeSec: number }> {
  const key = sessionSecret();
  if (!key) throw new Error('admin_not_configured');
  const sid = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const ttl = sessionTtlSec();
  const record: AdminSession = { sid, csrf, expiresAt: Date.now() + ttl * 1000 };
  await kv.set(KEYS.adminSession(sid), JSON.stringify(record), ttl * 1000);
  return { token: `${sid}.${sign(sid, key)}`, csrf, maxAgeSec: ttl };
}

export async function getAdminSession(req: Request, kv: KVDriver): Promise<AdminSession | null> {
  const key = sessionSecret();
  if (!key) return null;
  const cookies = parseCookies(req.headers.get('cookie'));
  const raw = cookies[ADMIN_COOKIE];
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const sid = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^[a-f0-9]{64}$/.test(sid) || !/^[a-f0-9]{64}$/.test(sig)) return null;
  if (!safeEqual(sig, sign(sid, key))) return null;
  let record: AdminSession | null = null;
  try {
    const stored = await kv.get(KEYS.adminSession(sid));
    if (!stored) return null;
    record = JSON.parse(stored) as AdminSession;
  } catch {
    return null;
  }
  if (!record || record.sid !== sid || record.expiresAt <= Date.now()) return null;
  return record;
}

export async function destroyAdminSession(kv: KVDriver, sid: string): Promise<void> {
  await kv.del([KEYS.adminSession(sid)]);
}

export function adminCookieHeader(token: string, maxAgeSec: number): string {
  const parts = [
    `${ADMIN_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSec}`,
    'Priority=High',
  ];
  if (process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}

export function clearAdminCookieHeader(): string {
  const parts = [`${ADMIN_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}

export type AdminAuthResult = { ok: true; session: AdminSession } | { ok: false; response: Response };

/** Server-side authorization for every admin endpoint. Mutations also require Origin + CSRF checks. */
export async function requireAdmin(req: Request, kv: KVDriver | null, opts: { mutating?: boolean } = {}): Promise<AdminAuthResult> {
  if (!kv) return { ok: false, response: errorResponse(503, 'queue_unavailable', 'The admin panel is unavailable because the data store is not configured.') };
  if (!sessionSecret()) return { ok: false, response: errorResponse(503, 'misconfigured', 'Admin authentication is not configured.') };
  const session = await getAdminSession(req, kv);
  if (!session) return { ok: false, response: errorResponse(401, 'unauthorized') };
  if (opts.mutating) {
    if (!sameOrigin(req)) return { ok: false, response: errorResponse(403, 'forbidden') };
    const token = req.headers.get(ADMIN_CSRF_HEADER) ?? '';
    if (!token || !safeEqual(token, session.csrf)) return { ok: false, response: errorResponse(403, 'forbidden') };
  }
  return { ok: true, session };
}

export type ThrottleStatus = { blocked: boolean; retryAfterSec: number };

export async function loginThrottleStatus(kv: KVDriver, ipHash: string): Promise<ThrottleStatus> {
  try {
    const [perIp, global] = await Promise.all([kv.get(KEYS.adminThrottle(ipHash)), kv.get(KEYS.adminThrottleGlobal)]);
    const blocked = Number(perIp ?? 0) >= MAX_FAILURES_PER_IP || Number(global ?? 0) >= MAX_FAILURES_GLOBAL;
    return { blocked, retryAfterSec: Math.ceil(THROTTLE_WINDOW_MS / 1000) };
  } catch {
    return { blocked: false, retryAfterSec: 0 };
  }
}

export async function recordLoginFailure(kv: KVDriver, ipHash: string): Promise<void> {
  try {
    const key = KEYS.adminThrottle(ipHash);
    const n = await kv.incr(key);
    if (n === 1) await kv.expire(key, THROTTLE_WINDOW_MS);
    const g = await kv.incr(KEYS.adminThrottleGlobal);
    if (g === 1) await kv.expire(KEYS.adminThrottleGlobal, THROTTLE_WINDOW_MS);
  } catch {
    // throttling is best-effort on store errors
  }
}

export async function clearLoginFailures(kv: KVDriver, ipHash: string): Promise<void> {
  await kv.del([KEYS.adminThrottle(ipHash)]).catch(() => undefined);
}
