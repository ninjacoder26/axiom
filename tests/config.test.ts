import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  DEFAULT_MODEL_POOL,
  browsingSectionSchema,
  limitsSectionSchema,
  mergeConfig,
  modelsSectionSchema,
  modelsUpdateSchema,
  systemSectionSchema,
} from '@/lib/config';

describe('configuration defaults and merging', () => {
  it('uses a 5 second global queue interval by default', () => {
    expect(DEFAULT_CONFIG.limits.queueIntervalMs).toBe(5000);
  });

  it('returns defaults for missing or invalid stored data', () => {
    expect(mergeConfig(DEFAULT_CONFIG, null)).toEqual(DEFAULT_CONFIG);
    const merged = mergeConfig(DEFAULT_CONFIG, { limits: { rpm: -5, queueIntervalMs: 'fast' }, system: { maintenanceMode: true }, unknown: true });
    expect(merged.limits.rpm).toBe(DEFAULT_CONFIG.limits.rpm);
    expect(merged.limits.queueIntervalMs).toBe(5000);
    expect(merged.system.maintenanceMode).toBe(true);
    expect(merged.system.publicAccess).toBe(true);
  });

  it('applies valid stored overrides', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, {
      limits: { rpm: 5, queueIntervalMs: 7000 },
      system: { publicAccess: false, maintenanceMode: false, maxOutputTokens: 1024 },
      browsing: { enabled: false, provider: 'brave' },
    });
    expect(merged.limits.rpm).toBe(5);
    expect(merged.limits.rph).toBe(DEFAULT_CONFIG.limits.rph);
    expect(merged.limits.queueIntervalMs).toBe(7000);
    expect(merged.system.publicAccess).toBe(false);
    expect(merged.system.maxOutputTokens).toBe(1024);
    expect(merged.browsing.enabled).toBe(false);
    expect(merged.browsing.provider).toBe('brave');
    expect(merged.browsing.maxResults).toBe(DEFAULT_CONFIG.browsing.maxResults);
  });

  it('keeps the default model inside the pool and rotates through defaults', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, {
      models: { pool: [{ id: 'qwen/qwen3.8-27b', enabled: true, contextWindow: 131072, maxOutput: 8192 }, { id: 'openai/gpt-oss-20b', enabled: false, contextWindow: 131072, maxOutput: 8192 }], defaultModel: 'not/a-model' },
    });
    expect(merged.models.defaultModel).toBe('qwen/qwen3.8-27b');
    expect(merged.models.rotation).toBe('round-robin');
  });

  it('does not allow stored configuration to change the rotation strategy', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, { models: { rotation: 'random' } });
    expect(merged.models.rotation).toBe('round-robin');
  });
});

describe('admin section validation', () => {
  it('accepts the default sections', () => {
    expect(modelsSectionSchema.safeParse({ pool: DEFAULT_MODEL_POOL, defaultModel: DEFAULT_CONFIG.models.defaultModel, maxRetriesPerRequest: 2, requestTimeoutMs: 45000, cooldownRateLimitMs: 60000, cooldownErrorMs: 30000 }).success).toBe(true);
    expect(limitsSectionSchema.safeParse({ ...DEFAULT_CONFIG.limits, maxRetriesPerRequest: 2, requestTimeoutMs: 45000, cooldownRateLimitMs: 60000, cooldownErrorMs: 30000 }).success).toBe(true);
    expect(browsingSectionSchema.safeParse(DEFAULT_CONFIG.browsing).success).toBe(true);
    expect(systemSectionSchema.safeParse(DEFAULT_CONFIG.system).success).toBe(true);
  });

  it('rejects out-of-range or malformed values', () => {
    expect(limitsSectionSchema.safeParse({ ...DEFAULT_CONFIG.limits, maxRetriesPerRequest: 2, requestTimeoutMs: 45000, cooldownRateLimitMs: 60000, cooldownErrorMs: 30000, queueIntervalMs: 10 }).success).toBe(false);
    expect(limitsSectionSchema.safeParse({ ...DEFAULT_CONFIG.limits, maxRetriesPerRequest: 2, requestTimeoutMs: 45000, cooldownRateLimitMs: 60000, cooldownErrorMs: 30000, rpm: 0 }).success).toBe(false);
    expect(browsingSectionSchema.safeParse({ ...DEFAULT_CONFIG.browsing, provider: 'google' }).success).toBe(false);
    expect(browsingSectionSchema.safeParse({ ...DEFAULT_CONFIG.browsing, maxResults: 50 }).success).toBe(false);
    expect(systemSectionSchema.safeParse({ maintenanceMode: 'yes', publicAccess: true, maxOutputTokens: 2048 }).success).toBe(false);
    expect(modelsUpdateSchema.safeParse({ pool: [], defaultModel: 'x' }).success).toBe(false);
    expect(modelsUpdateSchema.safeParse({ pool: [{ id: 'bad model id!', enabled: true, contextWindow: 8192, maxOutput: 2048 }], defaultModel: 'bad model id!' }).success).toBe(false);
  });
});
