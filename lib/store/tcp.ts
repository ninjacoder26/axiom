import net from 'node:net';
import tls from 'node:tls';
import type { KVDriver, Script } from './types';

type RespValue = string | number | null | RespValue[];

/**
 * Minimal RESP2 client for plain Redis over TCP/TLS.
 * Used for local development and integration tests (production uses Upstash REST).
 */
export class TcpRedisDriver implements KVDriver {
  readonly kind = 'tcp' as const;
  private readonly url: URL;
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private pending: { resolve: (v: RespValue) => void; reject: (e: Error) => void }[] = [];
  private connecting: Promise<void> | null = null;

  constructor(url: string) {
    this.url = new URL(url);
  }

  private async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const port = Number(this.url.port || 6379);
      const useTls = this.url.protocol === 'rediss:';
      const opts = { host: this.url.hostname, port };
      const socket = useTls ? tls.connect({ ...opts, servername: this.url.hostname }) : net.connect(opts);
      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new Error('store_timeout'));
      }, 8000);
      socket.once(useTls ? 'secureConnect' : 'connect', async () => {
        clearTimeout(timeout);
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        this.connecting = null;
        try {
          const password = decodeURIComponent(this.url.password || '');
          const username = decodeURIComponent(this.url.username || '');
          if (password) {
            await this.send(password === '' ? ['AUTH', password] : username ? ['AUTH', username, password] : ['AUTH', password]);
          }
          const db = this.url.pathname.replace('/', '');
          if (db && db !== '0') await this.send(['SELECT', db]);
          resolve();
        } catch (e) {
          reject(e instanceof Error ? e : new Error('store_auth_failed'));
        }
      });
      socket.on('data', (chunk) => this.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)));
      socket.on('error', () => this.fail(new Error('store_socket_error')));
      socket.on('close', () => this.fail(new Error('store_connection_closed')));
    });
    return this.connecting;
  }

  private fail(err: Error) {
    for (const p of this.pending.splice(0)) p.reject(err);
    this.socket = null;
    this.connecting = null;
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const parsed = this.parse(this.buffer, 0);
      if (!parsed) break;
      this.buffer = this.buffer.subarray(parsed.end);
      const p = this.pending.shift();
      if (!p) continue;
      if (parsed.error) p.reject(new Error(parsed.error));
      else p.resolve(parsed.value);
    }
  }

  private parse(buf: Buffer, offset: number): { value: RespValue; end: number; error?: string } | null {
    if (offset >= buf.length) return null;
    const type = String.fromCharCode(buf[offset]);
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;
    const line = buf.subarray(offset + 1, lineEnd).toString('utf8');
    if (type === '+') return { value: line, end: lineEnd + 2 };
    if (type === '-') return { value: null, error: line, end: lineEnd + 2 };
    if (type === ':') return { value: Number(line), end: lineEnd + 2 };
    if (type === '$') {
      const len = Number(line);
      if (len === -1) return { value: null, end: lineEnd + 2 };
      const start = lineEnd + 2;
      if (buf.length < start + len + 2) return null;
      return { value: buf.subarray(start, start + len).toString('utf8'), end: start + len + 2 };
    }
    if (type === '*') {
      const count = Number(line);
      if (count === -1) return { value: null, end: lineEnd + 2 };
      const items: RespValue[] = [];
      let cursor = lineEnd + 2;
      for (let i = 0; i < count; i++) {
        const item = this.parse(buf, cursor);
        if (!item) return null;
        if (item.error) return { value: null, error: item.error, end: item.end };
        items.push(item.value);
        cursor = item.end;
      }
      return { value: items, end: cursor };
    }
    return { value: null, error: 'protocol_error', end: buf.length };
  }

  private encode(args: (string | number)[]): Buffer {
    const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
    for (const a of args) {
      const b = Buffer.from(String(a), 'utf8');
      parts.push(Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n'));
    }
    return Buffer.concat(parts);
  }

  private async send(args: (string | number)[]): Promise<RespValue> {
    await this.connect();
    const socket = this.socket;
    if (!socket) throw new Error('store_not_connected');
    return new Promise<RespValue>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pending.findIndex((p) => p.resolve === wrappedResolve);
        if (idx >= 0) this.pending.splice(idx, 1);
        reject(new Error('store_timeout'));
      }, 10000);
      const wrappedResolve = (v: RespValue) => {
        clearTimeout(timer);
        resolve(v);
      };
      this.pending.push({ resolve: wrappedResolve, reject: (e) => { clearTimeout(timer); reject(e); } });
      socket.write(this.encode(args));
    });
  }

  async evalScript<T = unknown>(script: Script, keys: string[], args: (string | number)[]): Promise<T> {
    return (await this.send(['EVAL', script.source, keys.length, ...keys, ...args.map(String)])) as T;
  }

  async get(key: string): Promise<string | null> {
    const v = await this.send(['GET', key]);
    return v === null ? null : String(v);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    if (ttlMs && ttlMs > 0) await this.send(['SET', key, value, 'PX', Math.round(ttlMs)]);
    else await this.send(['SET', key, value]);
  }

  async del(keys: string[]): Promise<void> {
    if (keys.length) await this.send(['DEL', ...keys]);
  }

  async incr(key: string): Promise<number> {
    return Number(await this.send(['INCR', key]));
  }

  async expire(key: string, ttlMs: number): Promise<void> {
    await this.send(['PEXPIRE', key, Math.round(ttlMs)]);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    const v = await this.send(['HGETALL', key]);
    const out: Record<string, string> = {};
    if (Array.isArray(v)) {
      for (let i = 0; i + 1 < v.length; i += 2) out[String(v[i])] = String(v[i + 1]);
    }
    return out;
  }

  async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const cmd of commands) {
      try {
        results.push(await this.send(cmd));
      } catch {
        results.push(null);
      }
    }
    return results;
  }

  async ping(): Promise<boolean> {
    try {
      return String(await this.send(['PING'])).toUpperCase() === 'PONG';
    } catch {
      return false;
    }
  }
}
