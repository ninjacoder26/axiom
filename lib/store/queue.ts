export type TicketState = 'waiting' | 'processing' | 'done' | 'failed' | 'cancelled' | 'gone';

export type AcquireResult =
  | { ok: true; now: number }
  | { ok: false; reason: 'busy' | 'wait' | 'not_head' | 'expired' | 'invalid'; retryAfterMs: number; position?: number };

export type QueueStats = {
  waiting: number;
  busy: boolean;
  lastDispatchAt: number | null;
  nextDispatchAt: number | null;
};

/**
 * Global FIFO inference queue. All Groq requests must acquire a slot here.
 * Implementations: Redis (durable, shared across serverless instances) and
 * memory (local development only).
 */
export interface QueueBackend {
  readonly kind: string;
  enqueue(ticket: string, opts: { ttlMs: number; maxLen: number; staleMs: number }): Promise<{ ok: boolean; position: number }>;
  touch(ticket: string, ttlMs: number): Promise<{ state: TicketState; position: number | null }>;
  acquire(ticket: string, opts: { leaseMs: number; intervalMs: number; staleMs: number; metaTtlMs: number }): Promise<AcquireResult>;
  heartbeat(ticket: string, leaseMs: number, metaTtlMs: number): Promise<boolean>;
  release(ticket: string, state: 'done' | 'failed' | 'cancelled', metaTtlMs: number): Promise<void>;
  cancel(ticket: string, metaTtlMs: number): Promise<'cancelled' | 'cancelling' | 'missing' | 'done' | 'failed'>;
  isCancelled(ticket: string): Promise<boolean>;
  stats(intervalMs: number): Promise<QueueStats>;
}
