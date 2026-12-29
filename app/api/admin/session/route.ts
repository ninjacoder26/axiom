import {
  adminConfigured,
  clearAdminCookieHeader,
  destroyAdminSession,
  getAdminSession,
  requireAdmin,
} from '@/lib/auth';
import { errorResponse, jsonResponse, logError } from '@/lib/http';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const kv = getKV();
    if (!kv) return jsonResponse({ authenticated: false, configured: false, storeAvailable: false });
    if (!adminConfigured()) return jsonResponse({ authenticated: false, configured: false, storeAvailable: true });
    const session = await getAdminSession(req, kv);
    if (!session) return jsonResponse({ authenticated: false, configured: true, storeAvailable: true });
    return jsonResponse({ authenticated: true, csrf: session.csrf, expiresAt: session.expiresAt, configured: true, storeAvailable: true });
  } catch (err) {
    logError('api/admin/session', err);
    return errorResponse(500, 'server_error');
  }
}

export async function DELETE(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    await destroyAdminSession(kv, auth.session.sid);
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearAdminCookieHeader() });
  } catch (err) {
    logError('api/admin/session', err);
    return errorResponse(500, 'server_error');
  }
}
