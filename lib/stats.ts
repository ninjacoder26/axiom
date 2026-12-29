import { KEYS } from './keys';
import type { KVDriver } from './store/types';

export type ModelRuntimeState = {
  cooldownUntil: number;
  lastErrorAt: number | null;
  lastErrorCode: string | null;
  lastOkAt: number | null;
};

export type StatsSnapshot = {
  requests: number;
  success: number;
  failed: number;
  cancelled: number;
  rateLimitEvents: number;
  tokensIn: number;
  tokensOut: number;
  searches: number;
  searchFailures: number;
  lastModel: string | null;
  perModel: Record<string, { ok: number; fail: number; rateLimited: number }>;
};

/** Aggregate operational counters only. No conversation content is ever stored here. */
export async function getStats(kv: KVDriver): Promise<StatsSnapshot> {
  const raw = await kv.hgetall(KEYS.stats);
  const num = (k: string) => Number(raw[k] ?? 0) || 0;
  const perModel: StatsSnapshot['perModel'] = {};
  for (const [k, v] of Object.entries(raw)) {
    const m = /^m:(.+):(ok|fail|rl)$/.exec(k);
    if (!m) continue;
    const entry = (perModel[m[1]] ??= { ok: 0, fail: 0, rateLimited: 0 });
    if (m[2] === 'ok') entry.ok = Number(v) || 0;
    if (m[2] === 'fail') entry.fail = Number(v) || 0;
    if (m[2] === 'rl') entry.rateLimited = Number(v) || 0;
  }
  return {
    requests: num('requests'),
    success: num('success'),
    failed: num('failed'),
    cancelled: num('cancelled'),
    rateLimitEvents: num('rateLimitEvents'),
    tokensIn: num('tokensIn'),
    tokensOut: num('tokensOut'),
    searches: num('searches'),
    searchFailures: num('searchFailures'),
    lastModel: raw.lastModel ?? null,
    perModel,
  };
}

export async function recordRequest(kv: KVDriver): Promise<void> {
  await kv.pipeline([['HINCRBY', KEYS.stats, 'requests', 1]]).catch(() => undefined);
}

export async function recordSuccess(kv: KVDriver, model: string, tokensIn: number, tokensOut: number): Promise<void> {
  await Promise.all([
    kv
      .pipeline([
        ['HINCRBY', KEYS.stats, 'success', 1],
        ['HINCRBY', KEYS.stats, 'tokensIn', Math.max(0, Math.round(tokensIn))],
        ['HINCRBY', KEYS.stats, 'tokensOut', Math.max(0, Math.round(tokensOut))],
        ['HINCRBY', KEYS.stats, `m:${model}:ok`, 1],
        ['HSET', KEYS.stats, 'lastModel', model],
        ['SET', KEYS.modelLast, model],
      ])
      .catch(() => undefined),
    markModelOk(kv, model),
  ]);
}

export async function recordFailure(kv: KVDriver, opts: { cancelled?: boolean; model?: string } = {}): Promise<void> {
  const cmds: (string | number)[][] = [['HINCRBY', KEYS.stats, opts.cancelled ? 'cancelled' : 'failed', 1]];
  if (opts.model) cmds.push(['HINCRBY', KEYS.stats, `m:${opts.model}:fail`, 1]);
  await kv.pipeline(cmds).catch(() => undefined);
}

export async function recordRateLimitEvent(kv: KVDriver, model: string): Promise<void> {
  await kv
    .pipeline([
      ['HINCRBY', KEYS.stats, 'rateLimitEvents', 1],
      ['HINCRBY', KEYS.stats, `m:${model}:rl`, 1],
    ])
    .catch(() => undefined);
}

export async function recordSearch(kv: KVDriver, ok: boolean): Promise<void> {
  await kv
    .pipeline([['HINCRBY', KEYS.stats, ok ? 'searches' : 'searchFailures', 1]])
    .catch(() => undefined);
}

export async function getModelStates(kv: KVDriver): Promise<Record<string, ModelRuntimeState>> {
  const raw = await kv.hgetall(KEYS.modelState);
  const out: Record<string, ModelRuntimeState> = {};
  for (const [id, json] of Object.entries(raw)) {
    try {
      const p = JSON.parse(json) as Partial<ModelRuntimeState>;
      out[id] = {
        cooldownUntil: Number(p.cooldownUntil ?? 0) || 0,
        lastErrorAt: p.lastErrorAt ? Number(p.lastErrorAt) : null,
        lastErrorCode: p.lastErrorCode ?? null,
        lastOkAt: p.lastOkAt ? Number(p.lastOkAt) : null,
      };
    } catch {
      // ignore malformed state
    }
  }
  return out;
}

async function putState(kv: KVDriver, model: string, patch: Partial<ModelRuntimeState>): Promise<void> {
  try {
    const raw = await kv.hgetall(KEYS.modelState);
    let prev: ModelRuntimeState = { cooldownUntil: 0, lastErrorAt: null, lastErrorCode: null, lastOkAt: null };
    if (raw[model]) {
      try {
        prev = { ...prev, ...(JSON.parse(raw[model]) as Partial<ModelRuntimeState>) };
      } catch {
        // ignore
      }
    }
    const next = { ...prev, ...patch };
    await kv.pipeline([['HSET', KEYS.modelState, model, JSON.stringify(next)]]);
  } catch {
    // operational state is best-effort
  }
}

export async function markModelOk(kv: KVDriver, model: string): Promise<void> {
  await putState(kv, model, { lastOkAt: Date.now(), cooldownUntil: 0, lastErrorCode: null });
}

export async function setModelCooldown(kv: KVDriver, model: string, ms: number, code: string): Promise<number> {
  const until = Date.now() + Math.max(0, ms);
  await putState(kv, model, { cooldownUntil: until, lastErrorAt: Date.now(), lastErrorCode: code });
  return until;
}
