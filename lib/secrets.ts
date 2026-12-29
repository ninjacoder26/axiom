import { KEYS } from './keys';
import type { KVDriver } from './store/types';

/** Service API keys that can be managed from the admin panel (stored server-side in Redis). */
export type SecretField = 'groqApiKey' | 'tavilyApiKey' | 'braveApiKey' | 'serperApiKey';

export const SECRET_FIELDS: SecretField[] = ['groqApiKey', 'tavilyApiKey', 'braveApiKey', 'serperApiKey'];

const ENV_MAP: Record<SecretField, string> = {
  groqApiKey: 'GROQ_API_KEY',
  tavilyApiKey: 'TAVILY_API_KEY',
  braveApiKey: 'BRAVE_SEARCH_API_KEY',
  serperApiKey: 'SERPER_API_KEY',
};

export type StoredSecrets = Partial<Record<SecretField, string>>;
export type SecretSource = 'admin' | 'env' | 'none';
export type SearchKeys = { tavily: string | null; brave: string | null; serper: string | null };
export type ResolvedSecrets = {
  groqApiKey: string | null;
  groqSource: SecretSource;
  search: SearchKeys;
  searchSources: Record<'tavily' | 'brave' | 'serper', SecretSource>;
};

function normalizeValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400) return null;
  // API keys never contain whitespace or control characters.
  if (!/^\S+$/.test(trimmed)) return null;
  return trimmed;
}

export function envSecret(field: SecretField): string | null {
  return normalizeValue(process.env[ENV_MAP[field]]);
}

/** Validate a key value submitted from the admin panel. Returns null when invalid. */
export function validateSecretValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 400) return null;
  if (!/^[\x21-\x7e]+$/.test(trimmed)) return null;
  return trimmed;
}

export async function getStoredSecrets(kv: KVDriver | null): Promise<StoredSecrets> {
  if (!kv) return {};
  try {
    const raw = await kv.get(KEYS.secrets);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: StoredSecrets = {};
    for (const field of SECRET_FIELDS) {
      const v = normalizeValue(parsed?.[field]);
      if (v) out[field] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Resolve each key: admin-stored value first, then environment variable. */
export async function getResolvedSecrets(kv: KVDriver | null): Promise<ResolvedSecrets> {
  const stored = await getStoredSecrets(kv);
  const pick = (field: SecretField): { value: string | null; source: SecretSource } => {
    const admin = stored[field];
    if (admin) return { value: admin, source: 'admin' };
    const env = envSecret(field);
    if (env) return { value: env, source: 'env' };
    return { value: null, source: 'none' };
  };
  const groq = pick('groqApiKey');
  const tavily = pick('tavilyApiKey');
  const brave = pick('braveApiKey');
  const serper = pick('serperApiKey');
  return {
    groqApiKey: groq.value,
    groqSource: groq.source,
    search: { tavily: tavily.value, brave: brave.value, serper: serper.value },
    searchSources: { tavily: tavily.source, brave: brave.source, serper: serper.source },
  };
}

/**
 * Update stored keys. `undefined` leaves a key unchanged, `null` removes the
 * admin-stored value (environment fallback applies again), a string replaces it.
 */
export async function updateStoredSecrets(kv: KVDriver, patch: Partial<Record<SecretField, string | null | undefined>>): Promise<void> {
  const current = await getStoredSecrets(kv);
  const next: StoredSecrets = { ...current };
  for (const field of SECRET_FIELDS) {
    const incoming = patch[field];
    if (incoming === undefined) continue;
    if (incoming === null) {
      delete next[field];
    } else {
      const valid = validateSecretValue(incoming);
      if (!valid) throw new Error('invalid_secret_value');
      next[field] = valid;
    }
  }
  await kv.set(KEYS.secrets, JSON.stringify(next));
}

/** Never expose a full key to a browser: show only that it is set and its last 4 characters. */
export function maskSecret(value: string | null): string | null {
  if (!value) return null;
  if (value.length <= 6) return '••••••';
  return `••••••${value.slice(-4)}`;
}

export type SecretView = {
  groqApiKey: { configured: boolean; source: SecretSource; masked: string | null; envFallback: boolean };
  tavilyApiKey: { configured: boolean; source: SecretSource; masked: string | null; envFallback: boolean };
  braveApiKey: { configured: boolean; source: SecretSource; masked: string | null; envFallback: boolean };
  serperApiKey: { configured: boolean; source: SecretSource; masked: string | null; envFallback: boolean };
};

export async function getSecretsView(kv: KVDriver): Promise<SecretView> {
  const resolved = await getResolvedSecrets(kv);
  const view = (value: string | null, source: SecretSource, field: SecretField) => ({
    configured: Boolean(value),
    source,
    masked: maskSecret(value),
    envFallback: Boolean(envSecret(field)) && source !== 'env',
  });
  return {
    groqApiKey: view(resolved.groqApiKey, resolved.groqSource, 'groqApiKey'),
    tavilyApiKey: view(resolved.search.tavily, resolved.searchSources.tavily, 'tavilyApiKey'),
    braveApiKey: view(resolved.search.brave, resolved.searchSources.brave, 'braveApiKey'),
    serperApiKey: view(resolved.search.serper, resolved.searchSources.serper, 'serperApiKey'),
  };
}
