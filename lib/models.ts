import type { AppConfig, ModelPoolEntry } from './config';
import { KEYS } from './keys';
import { DEFAULT_MODEL_POOL } from './config';
import type { KVDriver } from './store/types';

export type DiscoveredModel = {
  id: string;
  contextWindow: number;
  maxOutput: number;
  ownedBy: string | null;
  active: boolean;
};

/** Enabled models in rotation order: the default model first, then the rest of the pool. */
export function orderedPool(models: AppConfig['models']): ModelPoolEntry[] {
  const enabled = models.pool.filter((m) => m.enabled);
  const def = enabled.find((m) => m.id === models.defaultModel);
  if (!def) return enabled;
  return [def, ...enabled.filter((m) => m.id !== def.id)];
}

export type Selection = { entry: ModelPoolEntry; index: number };

/**
 * Pick the next model for a request using round-robin order, skipping models
 * that already failed in this request or are in cooldown.
 */
export function pickModel(
  pool: ModelPoolEntry[],
  startIndex: number,
  excluded: ReadonlySet<string>,
  cooldownUntil: Record<string, number>,
  now: number,
): Selection | null {
  for (let hop = 0; hop < pool.length; hop++) {
    const index = (startIndex + hop) % pool.length;
    const entry = pool[index];
    if (excluded.has(entry.id)) continue;
    if ((cooldownUntil[entry.id] ?? 0) > now) continue;
    return { entry, index };
  }
  return null;
}

/** Choose the next round-robin start index from stored state. */
export async function getRotationStart(kv: KVDriver, poolLength: number): Promise<number> {
  if (poolLength <= 0) return 0;
  try {
    const raw = await kv.get(KEYS.modelRr);
    const n = Number(raw ?? 0);
    if (!Number.isFinite(n) || n < 0) return 0;
    return n % poolLength;
  } catch {
    return 0;
  }
}

/** Advance the round-robin pointer past the model that served the request. */
export async function setRotationNext(kv: KVDriver, servedIndex: number, poolLength: number): Promise<void> {
  if (poolLength <= 0) return;
  const next = (servedIndex + 1) % poolLength;
  await kv.set(KEYS.modelRr, String(next)).catch(() => undefined);
}

/** Filter Groq's /models list to models usable for chat completions. */
export function filterChatModels(raw: { id: string; context_window?: number; max_completion_tokens?: number; owned_by?: string; active?: boolean }[]): DiscoveredModel[] {
  const nonChat = /(whisper|tts|orpheus|prompt-guard|embed|guard|moderation|rerank|dall|flux|playai|distil-whisper)/i;
  return raw
    .filter((m) => m && typeof m.id === 'string' && !nonChat.test(m.id))
    .map((m) => ({
      id: m.id,
      contextWindow: Number.isFinite(Number(m.context_window)) && Number(m.context_window) > 0 ? Number(m.context_window) : 8192,
      maxOutput: Number.isFinite(Number(m.max_completion_tokens)) && Number(m.max_completion_tokens) > 0 ? Number(m.max_completion_tokens) : 4096,
      ownedBy: m.owned_by ?? null,
      active: m.active !== false,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Merge discovered models into a pool, keeping admin enable/disable choices. */
export function reconcilePool(discovered: DiscoveredModel[], existing: ModelPoolEntry[]): ModelPoolEntry[] {
  const byId = new Map(existing.map((m) => [m.id, m]));
  const pool: ModelPoolEntry[] = existing.map((m) => {
    const d = discovered.find((x) => x.id === m.id);
    return d ? { ...m, contextWindow: d.contextWindow, maxOutput: Math.min(m.maxOutput, d.maxOutput || m.maxOutput) } : m;
  });
  for (const d of discovered) {
    if (!byId.has(d.id)) {
      pool.push({ id: d.id, enabled: false, contextWindow: d.contextWindow, maxOutput: Math.min(d.maxOutput, 8192) });
    }
  }
  return pool;
}

export function defaultPool(): ModelPoolEntry[] {
  return DEFAULT_MODEL_POOL.map((m) => ({ ...m }));
}
