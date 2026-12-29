import { z } from 'zod';
import { KEYS } from './keys';
import type { KVDriver } from './store/types';

export type ModelPoolEntry = {
  id: string;
  enabled: boolean;
  contextWindow: number;
  maxOutput: number;
};

export type BrowsingProviderChoice = 'auto' | 'tavily' | 'brave' | 'serper' | 'duckduckgo';

export type AppConfig = {
  models: {
    pool: ModelPoolEntry[];
    defaultModel: string;
    rotation: 'round-robin';
    maxRetriesPerRequest: number;
    requestTimeoutMs: number;
    cooldownRateLimitMs: number;
    cooldownErrorMs: number;
  };
  limits: {
    rpm: number;
    rph: number;
    rpd: number;
    queueIntervalMs: number;
    maxQueueLength: number;
    waitTimeoutMs: number;
    ticketTtlMs: number;
    lockLeaseMs: number;
  };
  browsing: {
    enabled: boolean;
    provider: BrowsingProviderChoice;
    autoBrowse: boolean;
    maxResults: number;
    maxPages: number;
    maxCharsPerPage: number;
    fetchTimeoutMs: number;
  };
  system: {
    maintenanceMode: boolean;
    publicAccess: boolean;
    maxOutputTokens: number;
  };
};

export const DEFAULT_MODEL_POOL: ModelPoolEntry[] = [
  { id: 'openai/gpt-oss-120b', enabled: true, contextWindow: 131072, maxOutput: 8192 },
  { id: 'openai/gpt-oss-20b', enabled: true, contextWindow: 131072, maxOutput: 8192 },
  { id: 'qwen/qwen3.8-27b', enabled: true, contextWindow: 131072, maxOutput: 8192 },
  { id: 'allam-2-7b', enabled: false, contextWindow: 4096, maxOutput: 2048 },
];

export const DEFAULT_CONFIG: AppConfig = {
  models: {
    pool: DEFAULT_MODEL_POOL,
    defaultModel: 'openai/gpt-oss-120b',
    rotation: 'round-robin',
    maxRetriesPerRequest: 2,
    requestTimeoutMs: 45000,
    cooldownRateLimitMs: 60000,
    cooldownErrorMs: 30000,
  },
  limits: {
    rpm: 20,
    rph: 120,
    rpd: 500,
    queueIntervalMs: 5000,
    maxQueueLength: 100,
    waitTimeoutMs: 30000,
    ticketTtlMs: 120000,
    lockLeaseMs: 45000,
  },
  browsing: {
    enabled: true,
    provider: 'auto',
    autoBrowse: true,
    maxResults: 5,
    maxPages: 3,
    maxCharsPerPage: 3500,
    fetchTimeoutMs: 8000,
  },
  system: {
    maintenanceMode: false,
    publicAccess: true,
    maxOutputTokens: 2048,
  },
};

const modelEntrySchema = z.object({
  id: z.string().min(1).max(120).regex(/^[A-Za-z0-9._\-/]+$/),
  enabled: z.boolean(),
  contextWindow: z.number().int().min(1024).max(2_000_000),
  maxOutput: z.number().int().min(128).max(65536),
});

export const modelsSectionSchema = z.object({
  pool: z.array(modelEntrySchema).min(1).max(24),
  defaultModel: z.string().min(1).max(120),
  maxRetriesPerRequest: z.number().int().min(0).max(5),
  requestTimeoutMs: z.number().int().min(5000).max(120000),
  cooldownRateLimitMs: z.number().int().min(5000).max(3600000),
  cooldownErrorMs: z.number().int().min(5000).max(3600000),
});

export const modelsUpdateSchema = z.object({
  pool: z.array(modelEntrySchema).min(1).max(24),
  defaultModel: z.string().min(1).max(120),
});

export const limitsSectionSchema = z.object({
  rpm: z.number().int().min(1).max(600),
  rph: z.number().int().min(1).max(20000),
  rpd: z.number().int().min(1).max(200000),
  queueIntervalMs: z.number().int().min(1000).max(120000),
  maxQueueLength: z.number().int().min(1).max(1000),
  waitTimeoutMs: z.number().int().min(5000).max(50000),
  ticketTtlMs: z.number().int().min(30000).max(600000),
  lockLeaseMs: z.number().int().min(15000).max(120000),
  maxRetriesPerRequest: z.number().int().min(0).max(5),
  requestTimeoutMs: z.number().int().min(5000).max(120000),
  cooldownRateLimitMs: z.number().int().min(5000).max(3600000),
  cooldownErrorMs: z.number().int().min(5000).max(3600000),
});

export const browsingSectionSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(['auto', 'tavily', 'brave', 'serper', 'duckduckgo']),
  autoBrowse: z.boolean(),
  maxResults: z.number().int().min(1).max(10),
  maxPages: z.number().int().min(0).max(5),
  maxCharsPerPage: z.number().int().min(500).max(8000),
  fetchTimeoutMs: z.number().int().min(2000).max(15000),
});

export const systemSectionSchema = z.object({
  maintenanceMode: z.boolean(),
  publicAccess: z.boolean(),
  maxOutputTokens: z.number().int().min(256).max(8192),
});

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Merge stored configuration over defaults, applying schema validation per section. */
export function mergeConfig(base: AppConfig, stored: unknown): AppConfig {
  if (!isRec(stored)) return cloneConfig(base);
  const pick = <T>(schema: z.ZodType<T>, fallback: T, raw: unknown): T => {
    const merged = { ...(fallback as object), ...(isRec(raw) ? raw : {}) };
    const parsed = schema.safeParse(merged);
    return parsed.success ? parsed.data : fallback;
  };
  const models = pick(
    modelsSectionSchema,
    base.models,
    isRec(stored.models) ? { ...stored.models, rotation: 'round-robin' } : undefined,
  );
  // Keep the default model inside the pool; otherwise fall back to the first enabled model.
  let defaultModel = models.defaultModel;
  if (!models.pool.some((m) => m.id === defaultModel)) {
    defaultModel = (models.pool.find((m) => m.enabled) ?? models.pool[0]).id;
  }
  const limitsMerged = pick(
    limitsSectionSchema,
    {
      ...base.limits,
      maxRetriesPerRequest: base.models.maxRetriesPerRequest,
      requestTimeoutMs: base.models.requestTimeoutMs,
      cooldownRateLimitMs: base.models.cooldownRateLimitMs,
      cooldownErrorMs: base.models.cooldownErrorMs,
    },
    { ...base.limits, ...(isRec(stored.limits) ? stored.limits : {}) },
  );
  return {
    models: {
      pool: models.pool,
      defaultModel,
      rotation: 'round-robin',
      maxRetriesPerRequest: limitsMerged.maxRetriesPerRequest,
      requestTimeoutMs: limitsMerged.requestTimeoutMs,
      cooldownRateLimitMs: limitsMerged.cooldownRateLimitMs,
      cooldownErrorMs: limitsMerged.cooldownErrorMs,
    },
    limits: {
      rpm: limitsMerged.rpm,
      rph: limitsMerged.rph,
      rpd: limitsMerged.rpd,
      queueIntervalMs: limitsMerged.queueIntervalMs,
      maxQueueLength: limitsMerged.maxQueueLength,
      waitTimeoutMs: limitsMerged.waitTimeoutMs,
      ticketTtlMs: limitsMerged.ticketTtlMs,
      lockLeaseMs: limitsMerged.lockLeaseMs,
    },
    browsing: pick(browsingSectionSchema, base.browsing, stored.browsing),
    system: pick(systemSectionSchema, base.system, stored.system),
  };
}

export function cloneConfig(c: AppConfig): AppConfig {
  return JSON.parse(JSON.stringify(c)) as AppConfig;
}

export async function getConfig(kv: KVDriver): Promise<AppConfig> {
  try {
    const raw = await kv.get(KEYS.config);
    if (!raw) return cloneConfig(DEFAULT_CONFIG);
    return mergeConfig(DEFAULT_CONFIG, JSON.parse(raw));
  } catch {
    return cloneConfig(DEFAULT_CONFIG);
  }
}

export async function saveConfig(kv: KVDriver, config: AppConfig): Promise<void> {
  await kv.set(KEYS.config, JSON.stringify(config));
}
