import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { getConfig, modelsUpdateSchema, saveConfig, type AppConfig } from '@/lib/config';
import { GroqError, listGroqModels } from '@/lib/groq';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { KEYS } from '@/lib/keys';
import { filterChatModels, reconcilePool, type DiscoveredModel } from '@/lib/models';
import { getResolvedSecrets } from '@/lib/secrets';
import { getModelStates } from '@/lib/stats';
import { getKV } from '@/lib/store';
import type { KVDriver } from '@/lib/store/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type DiscoveredPayload = { models: DiscoveredModel[]; fetchedAt: number };

async function readDiscovered(kv: KVDriver): Promise<DiscoveredPayload | null> {
  try {
    const raw = await kv.get(KEYS.modelsDiscovered);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DiscoveredPayload;
    if (!parsed || !Array.isArray(parsed.models)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function modelsPayload(kv: KVDriver, config: AppConfig) {
  const [discovered, states, rrRaw, lastRaw, secrets] = await Promise.all([
    readDiscovered(kv),
    getModelStates(kv),
    kv.get(KEYS.modelRr).catch(() => null),
    kv.get(KEYS.modelLast).catch(() => null),
    getResolvedSecrets(kv),
  ]);
  return {
    pool: config.models.pool,
    defaultModel: config.models.defaultModel,
    rotation: config.models.rotation,
    discovered,
    states,
    rotationPointer: Number(rrRaw ?? 0) || 0,
    lastModel: lastRaw,
    groqConfigured: Boolean(secrets.groqApiKey),
    retry: {
      maxRetriesPerRequest: config.models.maxRetriesPerRequest,
      requestTimeoutMs: config.models.requestTimeoutMs,
      cooldownRateLimitMs: config.models.cooldownRateLimitMs,
      cooldownErrorMs: config.models.cooldownErrorMs,
    },
  };
}

export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const config = await getConfig(kv);
    return jsonResponse(await modelsPayload(kv, config));
  } catch (err) {
    logError('api/admin/models', err);
    return errorResponse(500, 'server_error');
  }
}

export async function PUT(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 32_000);
    if (!raw.ok) return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request');
    const parsed = modelsUpdateSchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request', 'Invalid model configuration.');

    const config = await getConfig(kv);
    const pool = parsed.data.pool;
    const enabled = pool.filter((m) => m.enabled);
    if (enabled.length === 0) return errorResponse(400, 'invalid_request', 'Enable at least one model.');
    if (!pool.some((m) => m.id === parsed.data.defaultModel)) return errorResponse(400, 'invalid_request', 'The default model must be in the pool.');
    if (!pool.some((m) => m.id === parsed.data.defaultModel && m.enabled)) return errorResponse(400, 'invalid_request', 'The default model must be enabled.');

    // Security: the pool may only contain discovered models or entries already in the pool.
    const discovered = await readDiscovered(kv);
    const allowed = new Set<string>([...config.models.pool.map((m) => m.id), ...(discovered?.models.map((m) => m.id) ?? [])]);
    if (pool.some((m) => !allowed.has(m.id))) return errorResponse(400, 'invalid_request', 'Unknown model in pool. Refresh the model list first.');

    config.models.pool = pool;
    config.models.defaultModel = parsed.data.defaultModel;
    await saveConfig(kv, config);
    return jsonResponse(await modelsPayload(kv, config));
  } catch (err) {
    logError('api/admin/models', err);
    return errorResponse(500, 'server_error');
  }
}

const postSchema = z.object({ action: z.literal('discover') });

/** Validate model availability against Groq's live /models endpoint. */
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
    const secrets = await getResolvedSecrets(kv);
    const apiKey = secrets.groqApiKey;
    if (!apiKey) return errorResponse(400, 'invalid_request', 'No Groq API key is set. Add one under API keys first.');

    let rawModels;
    try {
      rawModels = await listGroqModels(apiKey);
    } catch (err) {
      if (err instanceof GroqError && err.kind === 'fatal_auth') return errorResponse(400, 'invalid_request', 'Groq rejected the API key. Update it under API keys.');
      return errorResponse(502, 'unavailable', 'Could not reach Groq to refresh the model list. Try again shortly.');
    }

    const models = filterChatModels(rawModels);
    if (models.length === 0) return errorResponse(502, 'unavailable', 'Groq returned no usable chat models.');
    const payload: DiscoveredPayload = { models, fetchedAt: Date.now() };
    await kv.set(KEYS.modelsDiscovered, JSON.stringify(payload));

    const config = await getConfig(kv);
    config.models.pool = reconcilePool(models, config.models.pool);
    // Keep discovered models disabled until the admin enables them, and keep the default valid.
    const enabled = config.models.pool.filter((m) => m.enabled);
    if (enabled.length === 0) {
      const preferred = config.models.pool.find((m) => m.id === config.models.defaultModel) ?? config.models.pool[0];
      if (preferred) preferred.enabled = true;
    }
    if (!config.models.pool.some((m) => m.id === config.models.defaultModel && m.enabled)) {
      config.models.defaultModel = (config.models.pool.find((m) => m.enabled) ?? config.models.pool[0]).id;
    }
    await saveConfig(kv, config);
    return jsonResponse(await modelsPayload(kv, config));
  } catch (err) {
    logError('api/admin/models', err);
    return errorResponse(500, 'server_error');
  }
}
