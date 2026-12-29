import { requireAdmin } from '@/lib/auth';
import { getConfig, limitsSectionSchema, saveConfig } from '@/lib/config';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function limitsPayload(config: Awaited<ReturnType<typeof getConfig>>) {
  return {
    ...config.limits,
    maxRetriesPerRequest: config.models.maxRetriesPerRequest,
    requestTimeoutMs: config.models.requestTimeoutMs,
    cooldownRateLimitMs: config.models.cooldownRateLimitMs,
    cooldownErrorMs: config.models.cooldownErrorMs,
    concurrency: 1,
  };
}

export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const config = await getConfig(kv);
    return jsonResponse(limitsPayload(config));
  } catch (err) {
    logError('api/admin/limits', err);
    return errorResponse(500, 'server_error');
  }
}

export async function PUT(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 8192);
    if (!raw.ok) return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request');
    const parsed = limitsSectionSchema.safeParse(raw.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errorResponse(400, 'invalid_request', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid limits.');
    }
    const d = parsed.data;
    const config = await getConfig(kv);
    config.limits = {
      rpm: d.rpm,
      rph: d.rph,
      rpd: d.rpd,
      queueIntervalMs: d.queueIntervalMs,
      maxQueueLength: d.maxQueueLength,
      waitTimeoutMs: d.waitTimeoutMs,
      ticketTtlMs: d.ticketTtlMs,
      lockLeaseMs: d.lockLeaseMs,
    };
    config.models.maxRetriesPerRequest = d.maxRetriesPerRequest;
    config.models.requestTimeoutMs = d.requestTimeoutMs;
    config.models.cooldownRateLimitMs = d.cooldownRateLimitMs;
    config.models.cooldownErrorMs = d.cooldownErrorMs;
    await saveConfig(kv, config);
    return jsonResponse(limitsPayload(config));
  } catch (err) {
    logError('api/admin/limits', err);
    return errorResponse(500, 'server_error');
  }
}
