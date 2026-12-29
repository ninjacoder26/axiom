import type { KVDriver, Script } from './types';

/**
 * Upstash Redis REST driver. Works from serverless functions (no TCP).
 * Every call is a single HTTP request, so it is safe across Vercel instances.
 */
export class UpstashDriver implements KVDriver {
  readonly kind = 'upstash' as const;
  private readonly url: string;
  private readonly token: string;

  constructor(url: string, token: string) {
    this.url = url.replace(/\/+$/, '');
    this.token = token;
  }

  private async request<T>(path: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error('store_unreachable');
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new Error('store_bad_response');
    }
    if (!res.ok) {
      const err = (data as { error?: string })?.error;
      throw new Error(`store_error:${res.status}:${typeof err === 'string' ? err.slice(0, 200) : 'unknown'}`);
    }
    return data as T;
  }

  private async command<T>(cmd: (string | number)[]): Promise<T> {
    const data = await this.request<{ result?: T; error?: string }>('', cmd);
    if (data && typeof data === 'object' && typeof data.error === 'string') {
      throw new Error(`store_error:${data.error.slice(0, 200)}`);
    }
    return (data ? data.result : null) as T;
  }

  async evalScript<T = unknown>(script: Script, keys: string[], args: (string | number)[]): Promise<T> {
    return this.command<T>(['EVAL', script.source, keys.length, ...keys, ...args.map(String)]);
  }

  async get(key: string): Promise<string | null> {
    const v = await this.command<string | null>(['GET', key]);
    return v === undefined ? null : v;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    if (ttlMs && ttlMs > 0) await this.command(['SET', key, value, 'PX', Math.round(ttlMs)]);
    else await this.command(['SET', key, value]);
  }

  async del(keys: string[]): Promise<void> {
    if (keys.length) await this.command(['DEL', ...keys]);
  }

  async incr(key: string): Promise<number> {
    return Number(await this.command<number>(['INCR', key]));
  }

  async expire(key: string, ttlMs: number): Promise<void> {
    await this.command(['PEXPIRE', key, Math.round(ttlMs)]);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    const v = await this.command<unknown>(['HGETALL', key]);
    const out: Record<string, string> = {};
    if (Array.isArray(v)) {
      for (let i = 0; i + 1 < v.length; i += 2) out[String(v[i])] = String(v[i + 1]);
    } else if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = String(val);
    }
    return out;
  }

  async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    if (!commands.length) return [];
    const data = await this.request<{ result?: unknown; error?: string }[] | { error?: string }>('/pipeline', commands);
    if (!Array.isArray(data)) throw new Error('store_error:pipeline');
    return data.map((item) => {
      if (item && typeof item === 'object' && 'error' in item && item.error) {
        throw new Error(`store_error:${String(item.error).slice(0, 120)}`);
      }
      return item ? item.result : null;
    });
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.command<string>(['PING']);
      return pong === 'PONG' || String(pong).toUpperCase() === 'PONG';
    } catch {
      return false;
    }
  }
}
