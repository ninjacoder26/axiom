import type { KVDriver, Script } from './types';

type Entry = { value: string; expiresAt: number | null };

/**
 * In-process KV driver. For local development and tests only.
 * Never used on Vercel: production requires a durable Redis store.
 */
export class MemoryDriver implements KVDriver {
  readonly kind = 'memory' as const;
  private readonly store = new Map<string, Entry>();
  private readonly hashes = new Map<string, Map<string, string>>();

  private live(key: string): Entry | null {
    const e = this.store.get(key);
    if (!e) return null;
    if (e.expiresAt !== null && e.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return e;
  }

  private hash(key: string): Map<string, string> {
    let h = this.hashes.get(key);
    if (!h) {
      h = new Map();
      this.hashes.set(key, h);
    }
    return h;
  }

  async evalScript<T = unknown>(script: Script, keys: string[], args: (string | number)[]): Promise<T> {
    if (script.id === 'rateLimit') {
      const now = Date.now();
      const [l1, l2, l3] = args.slice(0, 3).map(Number);
      const limits = [l1, l2, l3];
      const counts = keys.map((k) => Number(this.live(k)?.value ?? '0'));
      const ttls = args.slice(3, 6).map(Number);
      for (let i = 0; i < 3; i++) {
        if (counts[i] + 1 > limits[i]) {
          const expiry = this.live(keys[i])?.expiresAt;
          return [0, i + 1, expiry ? Math.max(0, expiry - now) : 0] as unknown as T;
        }
      }
      for (let i = 0; i < 3; i++) {
        if (counts[i] === 0) {
          this.store.set(keys[i], { value: '1', expiresAt: now + ttls[i] });
        } else {
          const e = this.live(keys[i]);
          if (e) e.value = String(counts[i] + 1);
        }
      }
      return [1, 0, 0] as unknown as T;
    }
    throw new Error(`memory_eval_unsupported:${script.id}`);
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    this.store.set(key, { value, expiresAt: ttlMs && ttlMs > 0 ? Date.now() + ttlMs : null });
  }

  async del(keys: string[]): Promise<void> {
    for (const k of keys) {
      this.store.delete(k);
      this.hashes.delete(k);
    }
  }

  async incr(key: string): Promise<number> {
    const e = this.live(key);
    const next = Number(e?.value ?? '0') + 1;
    if (e) e.value = String(next);
    else this.store.set(key, { value: String(next), expiresAt: null });
    return next;
  }

  async expire(key: string, ttlMs: number): Promise<void> {
    const e = this.live(key);
    if (e) e.expiresAt = Date.now() + ttlMs;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.hash(key).entries());
  }

  async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const raw of commands) {
      const [cmd, ...a] = raw.map(String);
      const c = cmd.toUpperCase();
      if (c === 'HINCRBY') {
        const h = this.hash(a[0]);
        const next = Number(h.get(a[1]) ?? '0') + Number(a[2]);
        h.set(a[1], String(next));
        results.push(next);
      } else if (c === 'HSET') {
        const h = this.hash(a[0]);
        for (let i = 1; i + 1 < a.length; i += 2) h.set(a[i], a[i + 1]);
        results.push(1);
      } else if (c === 'HDEL') {
        const h = this.hash(a[0]);
        for (const f of a.slice(1)) h.delete(f);
        results.push(1);
      } else if (c === 'INCR') {
        results.push(await this.incr(a[0]));
      } else if (c === 'SET') {
        await this.set(a[0], a[1], a[2] === 'PX' ? Number(a[3]) : undefined);
        results.push('OK');
      } else if (c === 'DEL') {
        await this.del(a);
        results.push(1);
      } else {
        results.push(null);
      }
    }
    return results;
  }

  async ping(): Promise<boolean> {
    return true;
  }
}
