import { QUEUE_KEYS } from '../keys';
import {
  queueAcquireScript,
  queueCancelScript,
  queueEnqueueScript,
  queueHeartbeatScript,
  queueReleaseScript,
  queueTouchScript,
} from './scripts';
import type { KVDriver } from './types';
import type { AcquireResult, QueueBackend, QueueStats, TicketState } from './queue';

const VALID_STATES = ['waiting', 'processing', 'done', 'failed', 'cancelled'];

function toState(raw: unknown): TicketState {
  const s = String(raw ?? 'gone');
  return VALID_STATES.includes(s) ? (s as TicketState) : 'gone';
}

/** Durable global queue coordinated through Redis Lua scripts (atomic). */
export class RedisQueueBackend implements QueueBackend {
  readonly kind = 'redis';
  constructor(private readonly kv: KVDriver) {}

  async enqueue(ticket: string, opts: { ttlMs: number; maxLen: number; staleMs: number }) {
    const res = (await this.kv.evalScript(queueEnqueueScript, [QUEUE_KEYS.list, QUEUE_KEYS.meta(ticket)], [
      ticket,
      opts.ttlMs,
      opts.maxLen,
      QUEUE_KEYS.metaPrefix,
      opts.staleMs,
    ])) as unknown[];
    const status = String(res?.[0] ?? 'full');
    const pos = Number(res?.[1] ?? -1);
    return { ok: status === 'ok', position: Number.isFinite(pos) ? pos : -1 };
  }

  async touch(ticket: string, ttlMs: number) {
    const res = (await this.kv.evalScript(queueTouchScript, [QUEUE_KEYS.meta(ticket), QUEUE_KEYS.list], [ticket, ttlMs])) as unknown[];
    const state = toState(res?.[0]);
    const pos = Number(res?.[1] ?? -1);
    return { state, position: state === 'waiting' && pos >= 0 ? pos : null };
  }

  async acquire(ticket: string, opts: { leaseMs: number; intervalMs: number; staleMs: number; metaTtlMs: number }): Promise<AcquireResult> {
    const res = (await this.kv.evalScript(
      queueAcquireScript,
      [QUEUE_KEYS.list, QUEUE_KEYS.dispatch, QUEUE_KEYS.meta(ticket)],
      [ticket, opts.leaseMs, opts.intervalMs, QUEUE_KEYS.metaPrefix, opts.metaTtlMs, opts.staleMs],
    )) as unknown[];
    const code = String(res?.[0] ?? 'not_head');
    const value = Number(res?.[1] ?? -1);
    const position = Number(res?.[2] ?? -1);
    if (code === 'ok') return { ok: true, now: value };
    if (code === 'busy' || code === 'wait') {
      return { ok: false, reason: code, retryAfterMs: Math.max(0, value) };
    }
    if (code === 'not_head') {
      return { ok: false, reason: 'not_head', retryAfterMs: 600, position: position >= 0 ? position : undefined };
    }
    return { ok: false, reason: code === 'invalid' ? 'invalid' : 'expired', retryAfterMs: 0 };
  }

  async heartbeat(ticket: string, leaseMs: number, metaTtlMs: number): Promise<boolean> {
    const res = await this.kv.evalScript(queueHeartbeatScript, [QUEUE_KEYS.dispatch, QUEUE_KEYS.meta(ticket)], [ticket, leaseMs, metaTtlMs]);
    return Number(res) === 1;
  }

  async release(ticket: string, state: 'done' | 'failed' | 'cancelled', metaTtlMs: number): Promise<void> {
    await this.kv.evalScript(queueReleaseScript, [QUEUE_KEYS.dispatch, QUEUE_KEYS.meta(ticket)], [ticket, state, metaTtlMs]);
  }

  async cancel(ticket: string, metaTtlMs: number) {
    const res = (await this.kv.evalScript(queueCancelScript, [QUEUE_KEYS.list, QUEUE_KEYS.dispatch, QUEUE_KEYS.meta(ticket)], [ticket, metaTtlMs])) as unknown[];
    const code = String(res?.[0] ?? 'missing');
    if (code === 'cancelled' || code === 'cancelling' || code === 'done' || code === 'failed') return code;
    return 'missing' as const;
  }

  async isCancelled(ticket: string): Promise<boolean> {
    const raw = await this.kv.get(QUEUE_KEYS.meta(ticket));
    if (!raw) return false;
    const parts = raw.split(':');
    return parts[2] === '1';
  }

  async stats(intervalMs: number): Promise<QueueStats> {
    const res = await this.kv.pipeline([
      ['LLEN', QUEUE_KEYS.list],
      ['HGET', QUEUE_KEYS.dispatch, 'lock'],
      ['HGET', QUEUE_KEYS.dispatch, 'lockUntil'],
      ['HGET', QUEUE_KEYS.dispatch, 'lastDispatchAt'],
      ['TIME'],
    ]);
    const waiting = Number(res[0] ?? 0);
    const lock = res[1] ? String(res[1]) : '';
    const lockUntil = Number(res[2] ?? 0);
    const lastDispatchAt = res[3] ? Number(res[3]) : null;
    const time = Array.isArray(res[4]) ? (res[4] as string[]) : null;
    const now = time ? Number(time[0]) * 1000 + Math.floor(Number(time[1]) / 1000) : Date.now();
    const busy = Boolean(lock) && lockUntil > now;
    return {
      waiting,
      busy,
      lastDispatchAt,
      nextDispatchAt: lastDispatchAt !== null ? Math.max(lastDispatchAt + intervalMs, busy ? lockUntil : 0) : null,
    };
  }
}
