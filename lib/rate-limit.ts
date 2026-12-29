import { KEYS } from './keys';
import { rateLimitScript } from './store/scripts';
import type { KVDriver } from './store/types';

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; scope: 'minute' | 'hour' | 'day'; retryAfterSec: number };

/** Per-client request limits (hashed IP, fixed windows) enforced atomically in Redis. */
export async function checkRateLimit(
  kv: KVDriver,
  ipHash: string,
  limits: { rpm: number; rph: number; rpd: number },
  now: number = Date.now(),
): Promise<RateLimitResult> {
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  const day = Math.floor(now / 86_400_000);
  const keys = [KEYS.rateMinute(ipHash, minute), KEYS.rateHour(ipHash, hour), KEYS.rateDay(ipHash, day)];
  const res = (await kv.evalScript(rateLimitScript, keys, [
    limits.rpm,
    limits.rph,
    limits.rpd,
    60_000,
    3_600_000,
    86_400_000,
  ])) as unknown[];
  const allowed = Number(res?.[0]) === 1;
  if (allowed) return { allowed: true };
  const scopeNum = Number(res?.[1] ?? 1);
  const scope = scopeNum === 2 ? 'hour' : scopeNum === 3 ? 'day' : 'minute';
  const retryMs = Number(res?.[2] ?? 1000);
  return { allowed: false, scope, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
}
