import { describe, expect, it } from 'vitest';
import { checkRateLimit } from '@/lib/rate-limit';
import { MemoryDriver } from '@/lib/store/memory';

describe('client rate limits', () => {
  it('enforces requests per minute', async () => {
    const kv = new MemoryDriver();
    const limits = { rpm: 2, rph: 100, rpd: 1000 };
    const t = 1_800_000_000_000;
    expect(await checkRateLimit(kv, 'client-a', limits, t)).toEqual({ allowed: true });
    expect(await checkRateLimit(kv, 'client-a', limits, t + 1000)).toEqual({ allowed: true });
    const blocked = await checkRateLimit(kv, 'client-a', limits, t + 2000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.scope).toBe('minute');
      expect(blocked.retryAfterSec).toBeGreaterThan(0);
    }
    // A different client is unaffected.
    expect(await checkRateLimit(kv, 'client-b', limits, t + 2000)).toEqual({ allowed: true });
    // The next minute window resets.
    expect(await checkRateLimit(kv, 'client-a', limits, t + 61_000)).toEqual({ allowed: true });
  });

  it('enforces hourly and daily limits across minute windows', async () => {
    const kv = new MemoryDriver();
    const limits = { rpm: 10, rph: 2, rpd: 100 };
    const t = 1_800_000_000_000;
    await checkRateLimit(kv, 'client', limits, t);
    await checkRateLimit(kv, 'client', limits, t + 61_000);
    const blockedHour = await checkRateLimit(kv, 'client', limits, t + 122_000);
    expect(blockedHour.allowed).toBe(false);
    if (!blockedHour.allowed) expect(blockedHour.scope).toBe('hour');

    const kv2 = new MemoryDriver();
    const daily = { rpm: 10, rph: 10, rpd: 1 };
    await checkRateLimit(kv2, 'client', daily, t);
    const blockedDay = await checkRateLimit(kv2, 'client', daily, t + 120_000);
    expect(blockedDay.allowed).toBe(false);
    if (!blockedDay.allowed) expect(blockedDay.scope).toBe('day');
  });
});
