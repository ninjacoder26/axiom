import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { DEFAULT_CONFIG, cloneConfig, getConfig, saveConfig, systemSectionSchema } from '@/lib/config';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { describeStoreEnv, getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function systemPayload(config: Awaited<ReturnType<typeof getConfig>>) {
  const store = describeStoreEnv();
  return {
    ...config.system,
    store: { mode: store.mode, durable: store.mode !== 'memory' && store.mode !== 'unconfigured' },
  };
}

export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const config = await getConfig(kv);
    return jsonResponse(systemPayload(config));
  } catch (err) {
    logError('api/admin/system', err);
    return errorResponse(500, 'server_error');
  }
}

export async function PUT(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 4096);
    if (!raw.ok) return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request');
    const parsed = systemSectionSchema.safeParse(raw.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errorResponse(400, 'invalid_request', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid system settings.');
    }
    const config = await getConfig(kv);
    config.system = parsed.data;
    await saveConfig(kv, config);
    return jsonResponse(systemPayload(config));
  } catch (err) {
    logError('api/admin/system', err);
    return errorResponse(500, 'server_error');
  }
}

const postSchema = z.object({ action: z.literal('reset_config') });

/** Reset all operational configuration (models, limits, browsing, system) to defaults. Prompt history is kept. */
export async function POST(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 2048);
    if (!raw.ok) return errorResponse(400, 'invalid_request');
    const parsed = postSchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request');
    const fresh = cloneConfig(DEFAULT_CONFIG);
    await saveConfig(kv, fresh);
    return jsonResponse(systemPayload(fresh));
  } catch (err) {
    logError('api/admin/system', err);
    return errorResponse(500, 'server_error');
  }
}
