import type { AcquireResult, QueueBackend, QueueStats, TicketState } from './queue';

type Meta = { state: TicketState; enqueuedAt: number; cancelled: boolean; expiresAt: number };

/**
 * In-process FIFO queue with the same rules as the Redis backend.
 * Local development and tests only — not shared across serverless instances.
 */
export class MemoryQueueBackend implements QueueBackend {
  readonly kind = 'memory';
  private list: string[] = [];
  private meta = new Map<string, Meta>();
  private lock: { ticket: string; until: number } | null = null;
  private lastDispatchAt: number | null = null;

  private live(ticket: string): Meta | null {
    const m = this.meta.get(ticket);
    if (!m) return null;
    if (m.expiresAt <= Date.now()) {
      this.meta.delete(ticket);
      return null;
    }
    return m;
  }

  private pruneHead(staleMs: number, now: number): boolean {
    // Drop dead entries from the head; return false when a live or unknown head blocks.
    for (let i = 0; i < 64; i++) {
      const head = this.list[0];
      if (head === undefined) return true;
      const m = this.live(head);
      if (m && m.state === 'waiting' && now - m.enqueuedAt <= staleMs) return false;
      this.list.shift();
    }
    return false;
  }

  async enqueue(ticket: string, opts: { ttlMs: number; maxLen: number; staleMs: number }) {
    const now = Date.now();
    this.pruneHead(opts.staleMs, now);
    if (this.list.length >= opts.maxLen) return { ok: false, position: -1 };
    this.meta.set(ticket, { state: 'waiting', enqueuedAt: now, cancelled: false, expiresAt: now + opts.ttlMs });
    this.list.push(ticket);
    return { ok: true, position: this.list.indexOf(ticket) };
  }

  async touch(ticket: string, ttlMs: number) {
    const m = this.live(ticket);
    if (!m) return { state: 'gone' as TicketState, position: null };
    if (m.state === 'waiting') {
      m.expiresAt = Date.now() + ttlMs;
      const pos = this.list.indexOf(ticket);
      if (pos === -1) return { state: 'gone' as TicketState, position: null };
      return { state: 'waiting' as TicketState, position: pos };
    }
    return { state: m.state, position: null };
  }

  async acquire(ticket: string, opts: { leaseMs: number; intervalMs: number; staleMs: number; metaTtlMs: number }): Promise<AcquireResult> {
    const now = Date.now();
    if (this.lock && this.lock.until > now) {
      return { ok: false, reason: 'busy', retryAfterMs: this.lock.until - now };
    }
    if (this.pruneHead(opts.staleMs, now)) {
      return { ok: false, reason: 'not_head', retryAfterMs: 600 };
    }
    const head = this.list[0];
    if (head !== ticket) {
      const pos = this.list.indexOf(ticket);
      return { ok: false, reason: 'not_head', retryAfterMs: 600, position: pos >= 0 ? pos : undefined };
    }
    const m = this.live(ticket);
    if (!m) {
      this.list.shift();
      return { ok: false, reason: 'expired', retryAfterMs: 0 };
    }
    if (m.state !== 'waiting') {
      this.list.shift();
      return { ok: false, reason: 'invalid', retryAfterMs: 0 };
    }
    if (now - m.enqueuedAt > opts.staleMs) {
      this.list.shift();
      this.meta.delete(ticket);
      return { ok: false, reason: 'expired', retryAfterMs: 0 };
    }
    if (this.lastDispatchAt !== null && now < this.lastDispatchAt + opts.intervalMs) {
      return { ok: false, reason: 'wait', retryAfterMs: this.lastDispatchAt + opts.intervalMs - now };
    }
    this.list.shift();
    this.lock = { ticket, until: now + opts.leaseMs };
    this.lastDispatchAt = now;
    m.state = 'processing';
    m.enqueuedAt = now;
    m.cancelled = false;
    m.expiresAt = now + opts.metaTtlMs;
    return { ok: true, now };
  }

  async heartbeat(ticket: string, leaseMs: number, metaTtlMs: number): Promise<boolean> {
    if (!this.lock || this.lock.ticket !== ticket) return false;
    this.lock.until = Date.now() + leaseMs;
    const m = this.live(ticket);
    if (m) m.expiresAt = Date.now() + metaTtlMs;
    return true;
  }

  async release(ticket: string, state: 'done' | 'failed' | 'cancelled', metaTtlMs: number): Promise<void> {
    if (this.lock && this.lock.ticket === ticket) this.lock = null;
    const m = this.live(ticket);
    if (m) {
      m.state = state;
      m.expiresAt = Date.now() + metaTtlMs;
    }
  }

  async cancel(ticket: string, metaTtlMs: number) {
    const idx = this.list.indexOf(ticket);
    if (idx >= 0) this.list.splice(idx, 1);
    const m = this.live(ticket);
    if (!m) return 'missing' as const;
    if (m.state === 'waiting') {
      m.state = 'cancelled';
      m.expiresAt = Date.now() + metaTtlMs;
      return 'cancelled' as const;
    }
    if (m.state === 'processing') {
      m.cancelled = true;
      m.expiresAt = Date.now() + metaTtlMs;
      return 'cancelling' as const;
    }
    return m.state === 'done' ? ('done' as const) : ('failed' as const);
  }

  async isCancelled(ticket: string): Promise<boolean> {
    return this.live(ticket)?.cancelled === true;
  }

  async stats(intervalMs: number): Promise<QueueStats> {
    const now = Date.now();
    const busy = Boolean(this.lock && this.lock.until > now);
    return {
      waiting: this.list.length,
      busy,
      lastDispatchAt: this.lastDispatchAt,
      nextDispatchAt: this.lastDispatchAt !== null ? Math.max(this.lastDispatchAt + intervalMs, busy && this.lock ? this.lock.until : 0) : null,
    };
  }
}
