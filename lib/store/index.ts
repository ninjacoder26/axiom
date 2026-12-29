import { MemoryDriver } from './memory';
import { MemoryQueueBackend } from './queue-memory';
import { RedisQueueBackend } from './queue-redis';
import { TcpRedisDriver } from './tcp';
import type { QueueBackend } from './queue';
import type { KVDriver } from './types';
import { UpstashDriver } from './upstash';

type StoreGlobal = typeof globalThis & {
  __axiomStore?: { kv: KVDriver | null; queue: QueueBackend | null; key: string };
};

function envValue(...names: string[]): string | undefined {
  for (const n of names) {
    const v = process.env[n];
    if (v && v.trim()) return v.trim();
  }
  return undefined;
}

/** True when running in a real deployed/serverless environment that requires a shared store. */
export function isDeployedRuntime(): boolean {
  return Boolean(envValue('VERCEL', 'VERCEL_ENV', 'VERCEL_URL')) || process.env.NODE_ENV === 'production';
}

export function describeStoreEnv(): { mode: 'upstash' | 'tcp' | 'memory' | 'unconfigured'; production: boolean } {
  const upstashUrl = envValue('UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL');
  const upstashToken = envValue('UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN');
  const redisUrl = envValue('REDIS_URL');
  const production = isDeployedRuntime();
  if (upstashUrl && upstashToken) return { mode: 'upstash', production };
  if (redisUrl) return { mode: 'tcp', production };
  if (production) return { mode: 'unconfigured', production };
  return { mode: 'memory', production };
}

function buildStore(): { kv: KVDriver | null; queue: QueueBackend | null; key: string } {
  const upstashUrl = envValue('UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL');
  const upstashToken = envValue('UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN');
  const redisUrl = envValue('REDIS_URL');
  if (upstashUrl && upstashToken) {
    const kv = new UpstashDriver(upstashUrl, upstashToken);
    return { kv, queue: new RedisQueueBackend(kv), key: `upstash:${upstashUrl}` };
  }
  if (redisUrl) {
    const kv = new TcpRedisDriver(redisUrl);
    return { kv, queue: new RedisQueueBackend(kv), key: `tcp:${redisUrl}` };
  }
  if (isDeployedRuntime()) {
    // Do not silently fall back to memory in production: the queue must be global.
    return { kv: null, queue: null, key: 'unconfigured' };
  }
  const kv = new MemoryDriver();
  return { kv, queue: new MemoryQueueBackend(), key: 'memory' };
}

function currentStore() {
  const g = globalThis as StoreGlobal;
  const desired = buildStore();
  if (!g.__axiomStore || g.__axiomStore.key !== desired.key) g.__axiomStore = desired;
  return g.__axiomStore;
}

export function getKV(): KVDriver | null {
  return currentStore().kv;
}

export function getQueue(): QueueBackend | null {
  const s = currentStore();
  return s.kv && s.queue ? s.queue : null;
}

/** Test helper: force a fresh in-memory store. */
export function resetStoreForTests(): void {
  const g = globalThis as StoreGlobal;
  g.__axiomStore = undefined;
}
