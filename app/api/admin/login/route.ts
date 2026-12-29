import { z } from 'zod';
import {
  adminConfigured,
  adminCookieHeader,
  clearLoginFailures,
  createAdminSession,
  loginThrottleStatus,
  recordLoginFailure,
  verifyAdminPassword,
} from '@/lib/auth';
import { errorResponse, getClientIp, hashIp, jsonResponse, logError, readJson, sameOrigin, sleep } from '@/lib/http';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ password: z.string().min(1).max(256) });

export async function POST(req: Request) {
  try {
    const kv = getKV();
    if (!kv) return errorResponse(503, 'queue_unavailable', 'Admin login is unavailable because the data store is not configured.');
    if (!adminConfigured()) return errorResponse(503, 'misconfigured', 'Admin authentication is not configured.');
    if (req.headers.get('origin') && !sameOrigin(req)) return errorResponse(403, 'forbidden');

    const raw = await readJson(req, 2048);
    if (!raw.ok) return errorResponse(400, 'invalid_request');
    const parsed = bodySchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request');

    const ipHash = hashIp(getClientIp(req));
    const throttle = await loginThrottleStatus(kv, ipHash);
    if (throttle.blocked) {
      return errorResponse(429, 'locked', 'Too many failed sign-in attempts. Please try again later.', {
        'Retry-After': String(throttle.retryAfterSec),
      });
    }

    const ok = await verifyAdminPassword(parsed.data.password);
    if (!ok) {
      await recordLoginFailure(kv, ipHash);
      await sleep(350);
      return errorResponse(401, 'unauthorized', 'Incorrect password.');
    }

    await clearLoginFailures(kv, ipHash);
    const session = await createAdminSession(kv);
    return jsonResponse(
      { ok: true, csrf: session.csrf },
      200,
      { 'Set-Cookie': adminCookieHeader(session.token, session.maxAgeSec) },
    );
  } catch (err) {
    logError('api/admin/login', err);
    return errorResponse(500, 'server_error');
  }
}
