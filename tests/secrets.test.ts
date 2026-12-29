import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getResolvedSecrets,
  getSecretsView,
  getStoredSecrets,
  maskSecret,
  updateStoredSecrets,
  validateSecretValue,
} from '@/lib/secrets';
import { MemoryDriver } from '@/lib/store/memory';

const ENV_KEYS = ['GROQ_API_KEY', 'TAVILY_API_KEY', 'BRAVE_SEARCH_API_KEY', 'SERPER_API_KEY'] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('admin-managed secrets', () => {
  it('validates key values', () => {
    expect(validateSecretValue('gsk_' + 'a'.repeat(40))).toBe('gsk_' + 'a'.repeat(40));
    expect(validateSecretValue('  gsk_abc12345  ')).toBe('gsk_abc12345');
    expect(validateSecretValue('short')).toBeNull();
    expect(validateSecretValue('has spaces in key value')).toBeNull();
    expect(validateSecretValue('line\nbreak'.repeat(3))).toBeNull();
    expect(validateSecretValue(null)).toBeNull();
  });

  it('prefers admin-stored keys over environment variables and falls back when removed', async () => {
    process.env.GROQ_API_KEY = 'env-groq-key-123456';
    const kv = new MemoryDriver();
    let resolved = await getResolvedSecrets(kv);
    expect(resolved.groqApiKey).toBe('env-groq-key-123456');
    expect(resolved.groqSource).toBe('env');

    await updateStoredSecrets(kv, { groqApiKey: 'admin-groq-key-abcdef', tavilyApiKey: 'tvly-admin-key-123' });
    resolved = await getResolvedSecrets(kv);
    expect(resolved.groqApiKey).toBe('admin-groq-key-abcdef');
    expect(resolved.groqSource).toBe('admin');
    expect(resolved.search.tavily).toBe('tvly-admin-key-123');
    expect(resolved.searchSources.tavily).toBe('admin');

    // null removes the admin override; the environment value becomes active again
    await updateStoredSecrets(kv, { groqApiKey: null });
    resolved = await getResolvedSecrets(kv);
    expect(resolved.groqApiKey).toBe('env-groq-key-123456');
    expect(resolved.groqSource).toBe('env');
    expect((await getStoredSecrets(kv)).groqApiKey).toBeUndefined();
    expect((await getStoredSecrets(kv)).tavilyApiKey).toBe('tvly-admin-key-123');
  });

  it('treats undefined as unchanged and rejects invalid values without writing', async () => {
    const kv = new MemoryDriver();
    await updateStoredSecrets(kv, { braveApiKey: 'brave-key-123456' });
    await updateStoredSecrets(kv, { groqApiKey: undefined, braveApiKey: undefined });
    expect((await getStoredSecrets(kv)).braveApiKey).toBe('brave-key-123456');
    await expect(updateStoredSecrets(kv, { serperApiKey: 'bad key' })).rejects.toThrow('invalid_secret_value');
    expect((await getStoredSecrets(kv)).serperApiKey).toBeUndefined();
  });

  it('returns masked views only, never the full key', async () => {
    const kv = new MemoryDriver();
    await updateStoredSecrets(kv, { groqApiKey: 'gsk_supersecretvalue9876' });
    const view = await getSecretsView(kv);
    expect(view.groqApiKey.configured).toBe(true);
    expect(view.groqApiKey.source).toBe('admin');
    expect(view.groqApiKey.masked).toBe(maskSecret('gsk_supersecretvalue9876'));
    expect(view.groqApiKey.masked).not.toContain('supersecret');
    expect(JSON.stringify(view)).not.toContain('gsk_supersecretvalue9876');
    expect(view.tavilyApiKey.configured).toBe(false);
    expect(view.tavilyApiKey.source).toBe('none');
  });
});
