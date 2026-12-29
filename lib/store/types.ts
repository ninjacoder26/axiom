/** A named Lua script. Redis drivers send `source`; the in-memory dev driver uses `id`. */
export type Script = { id: string; source: string };

export type KVDriverKind = 'upstash' | 'tcp' | 'memory';

/**
 * Small key-value interface over Redis (Upstash REST or local TCP) with an
 * in-memory fallback for local development only.
 */
export interface KVDriver {
  readonly kind: KVDriverKind;
  evalScript<T = unknown>(script: Script, keys: string[], args: (string | number)[]): Promise<T>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  del(keys: string[]): Promise<void>;
  incr(key: string): Promise<number>;
  expire(key: string, ttlMs: number): Promise<void>;
  hgetall(key: string): Promise<Record<string, string>>;
  pipeline(commands: (string | number)[][]): Promise<unknown[]>;
  ping(): Promise<boolean>;
}

export type ScriptResult = (string | number | null)[];

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
