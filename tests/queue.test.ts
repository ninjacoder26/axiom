import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QueueBackend } from '@/lib/store/queue';
import { MemoryQueueBackend } from '@/lib/store/queue-memory';
import { RedisQueueBackend } from '@/lib/store/queue-redis';
import { TcpRedisDriver } from '@/lib/store/tcp';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type BackendFactory = { name: string; create: () => Promise<{ queue: QueueBackend; reset: () => Promise<void> } | null> };

const T = '0123456789abcdef0123456789abcdef';

function ticket(n: number): string {
  return n.toString(16).padStart(32, '0');
}
void T;

const memoryFactory: BackendFactory = {
  name: 'memory',
  create: async () => {
    const queue = new MemoryQueueBackend();
    return { queue, reset: async () => undefined };
  },
};

const redisFactory: BackendFactory = {
  name: 'redis',
  create: async () => {
    const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6399/15';
    const driver = new TcpRedisDriver(url);
    if (!(await driver.ping())) return null;
    const queue = new RedisQueueBackend(driver);
    const flush = async () => {
      await driver.evalScript({ id: 'flushdb', source: "return redis.call('FLUSHDB')" }, [], []);
    };
    await flush();
    return { queue, reset: flush };
  },
};

for (const factory of [memoryFactory, redisFactory]) {
  describe(`global queue (${factory.name})`, () => {
    let queue: QueueBackend | null = null;
    let reset: () => Promise<void> = async () => undefined;
    let available = true;

    const enq = (q: QueueBackend, t: string, over: Partial<{ ttlMs: number; maxLen: number; staleMs: number }> = {}) =>
      q.enqueue(t, { ttlMs: 10_000, maxLen: 10, staleMs: 5000, ...over });
    const acq = (q: QueueBackend, t: string, over: Partial<{ leaseMs: number; intervalMs: number; staleMs: number; metaTtlMs: number }> = {}) =>
      q.acquire(t, { leaseMs: 2000, intervalMs: 150, staleMs: 5000, metaTtlMs: 10_000, ...over });

    beforeEach(async () => {
      const created = await factory.create();
      if (!created) {
        available = false;
        return;
      }
      available = true;
      queue = created.queue;
      reset = created.reset;
      await reset();
    });

    afterEach(async () => {
      if (available) await reset();
    });

    it('keeps FIFO order and rejects non-head tickets', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      const c = ticket(3);
      expect(await enq(queue, a)).toEqual({ ok: true, position: 0 });
      expect(await enq(queue, b)).toEqual({ ok: true, position: 1 });
      expect(await enq(queue, c)).toEqual({ ok: true, position: 2 });

      const early = await acq(queue, b);
      expect(early.ok).toBe(false);
      if (!early.ok) {
        expect(early.reason).toBe('not_head');
        expect(early.position).toBe(1);
      }

      expect((await acq(queue, a)).ok).toBe(true);
      await queue.release(a, 'done', 10_000);
      await sleep(170);
      expect((await acq(queue, b)).ok).toBe(true);
      await queue.release(b, 'done', 10_000);
      await sleep(170);
      expect((await acq(queue, c)).ok).toBe(true);
      await queue.release(c, 'done', 10_000);
    });

    it('allows only one active request at a time', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, {});
      await enq(queue, b, {});
      expect((await acq(queue, a)).ok).toBe(true);
      const second = await acq(queue, b);
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(second.reason).toBe('busy');
        expect(second.retryAfterMs).toBeGreaterThan(0);
      }
      await queue.release(a, 'done', 10_000);
    });

    it('enforces the minimum interval between dispatches even after release', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, {});
      await enq(queue, b, {});
      const t0 = Date.now();
      expect((await acq(queue, a, { intervalMs: 300 })).ok).toBe(true);
      await queue.release(a, 'done', 10_000);
      const tooSoon = await acq(queue, b, { intervalMs: 300 });
      expect(tooSoon.ok).toBe(false);
      if (!tooSoon.ok) {
        expect(tooSoon.reason).toBe('wait');
        expect(tooSoon.retryAfterMs).toBeGreaterThan(0);
        expect(tooSoon.retryAfterMs).toBeLessThanOrEqual(310);
      }
      // 300 ms after the first dispatch, the next request may go.
      const wait = Math.max(0, 320 - (Date.now() - t0));
      await sleep(wait);
      expect((await acq(queue, b, { intervalMs: 300 })).ok).toBe(true);
      await queue.release(b, 'done', 10_000);
    });

    it('skips cancelled tickets at the head', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, {});
      await enq(queue, b, {});
      expect(await queue.cancel(a, 10_000)).toBe('cancelled');
      const res = await acq(queue, b, { intervalMs: 0 });
      expect(res.ok).toBe(true);
      await queue.release(b, 'done', 10_000);
    });

    it('drops stale waiting tickets when the queue advances', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, { staleMs: 60 });
      await sleep(100);
      const second = await enq(queue, b, { staleMs: 60 });
      expect(second).toEqual({ ok: true, position: 0 });
      expect((await acq(queue, b, { staleMs: 60, intervalMs: 0 })).ok).toBe(true);
      await queue.release(b, 'done', 10_000);
    });

    it('rejects enqueue when the queue is full', async () => {
      if (!available || !queue) return;
      expect((await enq(queue, ticket(1), { maxLen: 1 })).ok).toBe(true);
      expect((await enq(queue, ticket(2), { maxLen: 1 })).ok).toBe(false);
    });

    it('reports ticket states via touch and tracks cancellation of an active request', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      expect((await queue.touch(a, 10_000)).state).toBe('gone');
      await enq(queue, a, {});
      const touched = await queue.touch(a, 10_000);
      expect(touched).toEqual({ state: 'waiting', position: 0 });

      expect((await acq(queue, a, { intervalMs: 0 })).ok).toBe(true);
      expect((await queue.touch(a, 10_000)).state).toBe('processing');
      expect(await queue.isCancelled(a)).toBe(false);
      expect(await queue.cancel(a, 10_000)).toBe('cancelling');
      expect(await queue.isCancelled(a)).toBe(true);
      await queue.release(a, 'cancelled', 10_000);
      expect((await queue.touch(a, 10_000)).state).toBe('cancelled');
    });

    it('renews the lease with heartbeat only for the lock holder', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, {});
      expect(await queue.heartbeat(b, 5000, 10_000)).toBe(false);
      expect((await acq(queue, a, { leaseMs: 400, intervalMs: 0 })).ok).toBe(true);
      expect(await queue.heartbeat(a, 4000, 10_000)).toBe(true);
      await sleep(500); // original lease would have expired
      expect((await queue.stats(100)).busy).toBe(true);
      expect(await queue.heartbeat(b, 4000, 10_000)).toBe(false);
      await queue.release(a, 'done', 10_000);
      expect((await queue.stats(100)).busy).toBe(false);
    });

    it('reports queue stats including last dispatch', async () => {
      if (!available || !queue) return;
      const a = ticket(1);
      const b = ticket(2);
      await enq(queue, a, {});
      await enq(queue, b, {});
      const before = await queue.stats(5000);
      expect(before.waiting).toBe(2);
      expect(before.busy).toBe(false);
      expect(before.lastDispatchAt).toBeNull();
      expect((await acq(queue, a, { intervalMs: 5000 })).ok).toBe(true);
      const during = await queue.stats(5000);
      expect(during.waiting).toBe(1);
      expect(during.busy).toBe(true);
      expect(during.lastDispatchAt).toBeGreaterThan(0);
      expect(during.nextDispatchAt).toBeGreaterThanOrEqual(during.lastDispatchAt! + 5000);
      await queue.release(a, 'done', 10_000);
    });
  });
}
