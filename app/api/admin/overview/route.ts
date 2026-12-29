import { requireAdmin } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { jsonResponse, logError } from '@/lib/http';
import { KEYS } from '@/lib/keys';
import { getPromptState } from '@/lib/prompts';
import { getResolvedSecrets } from '@/lib/secrets';
import { configuredProviders, resolveProvider } from '@/lib/search/providers';
import { getModelStates, getStats } from '@/lib/stats';
import { describeStoreEnv, getKV, getQueue } from '@/lib/store';
import type { DiscoveredModel } from '@/lib/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Admin overview: aggregate operational metrics only. Never conversation content. */
export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return jsonResponse({ error: { code: 'queue_unavailable' } }, 503);
    const queue = getQueue();

    const [config, promptState, stats, states, queueStats, discoveredRaw, rrRaw, lastRaw, secrets] = await Promise.all([
      getConfig(kv),
      getPromptState(kv),
      getStats(kv),
      getModelStates(kv),
      queue ? queue.stats(0).catch(() => null) : Promise.resolve(null),
      kv.get(KEYS.modelsDiscovered).catch(() => null),
      kv.get(KEYS.modelRr).catch(() => null),
      kv.get(KEYS.modelLast).catch(() => null),
      getResolvedSecrets(kv),
    ]);

    let discovered: { models: DiscoveredModel[]; fetchedAt: number } | null = null;
    if (discoveredRaw) {
      try {
        discovered = JSON.parse(discoveredRaw) as { models: DiscoveredModel[]; fetchedAt: number };
      } catch {
        discovered = null;
      }
    }

    const intervalMs = config.limits.queueIntervalMs;
    const qs = queue && queueStats ? await queue.stats(intervalMs).catch(() => null) : null;
    const providerChoice = config.browsing.provider;
    const resolvedProvider = resolveProvider(providerChoice, secrets.search);
    const store = describeStoreEnv();

    return jsonResponse({
      generatedAt: Date.now(),
      stats,
      models: config.models.pool.map((m) => ({
        id: m.id,
        enabled: m.enabled,
        contextWindow: m.contextWindow,
        maxOutput: m.maxOutput,
        isDefault: m.id === config.models.defaultModel,
        state: states[m.id] ?? null,
        counts: stats.perModel[m.id] ?? { ok: 0, fail: 0, rateLimited: 0 },
      })),
      defaultModel: config.models.defaultModel,
      lastModel: lastRaw ?? stats.lastModel,
      rotationPointer: Number(rrRaw ?? 0) || 0,
      rotation: config.models.rotation,
      queue: {
        waiting: qs?.waiting ?? 0,
        busy: qs?.busy ?? false,
        lastDispatchAt: qs?.lastDispatchAt ?? null,
        nextDispatchAt: qs?.nextDispatchAt ?? null,
        intervalMs,
        maxQueueLength: config.limits.maxQueueLength,
        waitTimeoutMs: config.limits.waitTimeoutMs,
      },
      prompt: {
        version: promptState.current.version,
        updatedAt: promptState.current.createdAt,
        source: promptState.current.source,
      },
      browsing: {
        enabled: config.browsing.enabled,
        providerChoice,
        provider: resolvedProvider,
        available: Boolean(config.browsing.enabled && resolvedProvider),
        configuredProviders: configuredProviders(secrets.search),
        autoBrowse: config.browsing.autoBrowse,
      },
      system: {
        maintenanceMode: config.system.maintenanceMode,
        publicAccess: config.system.publicAccess,
        maxOutputTokens: config.system.maxOutputTokens,
      },
      limits: {
        rpm: config.limits.rpm,
        rph: config.limits.rph,
        rpd: config.limits.rpd,
      },
      store: {
        mode: store.mode,
        production: store.production,
        durable: store.mode !== 'memory' && store.mode !== 'unconfigured',
      },
      groqConfigured: Boolean(secrets.groqApiKey),
      discoveredFetchedAt: discovered?.fetchedAt ?? null,
    });
  } catch (err) {
    logError('api/admin/overview', err);
    return jsonResponse({ error: { code: 'server_error', message: 'Something went wrong.' } }, 500);
  }
}
