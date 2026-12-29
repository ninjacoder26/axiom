import type { Script } from './types';

/**
 * Atomic client rate limit for three sliding windows (minute, hour, day).
 * KEYS: [minuteKey, hourKey, dayKey]
 * ARGV: [rpmLimit, rphLimit, rpdLimit, minuteTtlMs, hourTtlMs, dayTtlMs]
 * Returns: [allowed(0|1), blockedScope(0|1|2|3), retryAfterMs]
 */
export const rateLimitScript: Script = {
  id: 'rateLimit',
  source: `
local c1 = tonumber(redis.call('GET', KEYS[1]) or '0')
local c2 = tonumber(redis.call('GET', KEYS[2]) or '0')
local c3 = tonumber(redis.call('GET', KEYS[3]) or '0')
local l1 = tonumber(ARGV[1]); local l2 = tonumber(ARGV[2]); local l3 = tonumber(ARGV[3])
if c1 + 1 > l1 then return {0, 1, tonumber(redis.call('PTTL', KEYS[1]))} end
if c2 + 1 > l2 then return {0, 2, tonumber(redis.call('PTTL', KEYS[2]))} end
if c3 + 1 > l3 then return {0, 3, tonumber(redis.call('PTTL', KEYS[3]))} end
redis.call('INCR', KEYS[1]); if c1 == 0 then redis.call('PEXPIRE', KEYS[1], ARGV[4]) end
redis.call('INCR', KEYS[2]); if c2 == 0 then redis.call('PEXPIRE', KEYS[2], ARGV[5]) end
redis.call('INCR', KEYS[3]); if c3 == 0 then redis.call('PEXPIRE', KEYS[3], ARGV[6]) end
return {1, 0, 0}
`,
};

/**
 * Append a ticket to the global FIFO queue and record only its opaque state.
 * KEYS: [queueList, metaKey]
 * ARGV: [ticket, metaTtlMs, maxQueueLength, metaPrefix, staleWaitingMs]
 * Returns: ['ok', position] | ['full', '-1']
 */
export const queueEnqueueScript: Script = {
  id: 'queueEnqueue',
  source: `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
for i = 1, 16 do
  local head = redis.call('LINDEX', KEYS[1], 0)
  if not head then break end
  local raw = redis.call('GET', ARGV[4] .. head)
  local alive = false
  if raw then
    local st, en = string.match(raw, '^([^:]+):([^:]+):')
    if st == 'waiting' and en and (now - tonumber(en)) <= tonumber(ARGV[5]) then alive = true end
  end
  if alive then break end
  redis.call('LPOP', KEYS[1])
end
if redis.call('LLEN', KEYS[1]) >= tonumber(ARGV[3]) then return {'full', '-1'} end
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('SET', KEYS[2], 'waiting:' .. tostring(now) .. ':0', 'PX', ARGV[2])
local pos = redis.call('LPOS', KEYS[1], ARGV[1])
return {'ok', tostring(pos or -1)}
`,
};

/**
 * Refresh a waiting ticket's TTL and report its state.
 * KEYS: [metaKey, queueList]
 * ARGV: [ticket, ttlMs]
 * Returns: [state, position]
 */
export const queueTouchScript: Script = {
  id: 'queueTouch',
  source: `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'gone', '-1'} end
local st = string.match(raw, '^([^:]+):')
if st == 'waiting' then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  local pos = redis.call('LPOS', KEYS[2], ARGV[1])
  if not pos then return {'gone', '-1'} end
  return {'waiting', tostring(pos)}
end
return {st or 'gone', '-1'}
`,
};

/**
 * Atomically try to become the single global Groq dispatch slot.
 * Enforces: FIFO head, one active request, and a global minimum interval
 * between dispatches. Stale/cancelled tickets at the head are dropped.
 * KEYS: [queueList, dispatchHash, metaKey]
 * ARGV: [ticket, leaseMs, intervalMs, metaPrefix, metaTtlMs, staleWaitingMs]
 * Returns: [result, value, position]
 *   result: ok (value = dispatch time) | wait (value = retryAfterMs) |
 *           busy (value = msUntilLockExpiry) | not_head (position) |
 *           expired | invalid
 */
export const queueAcquireScript: Script = {
  id: 'queueAcquire',
  source: `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local lock = redis.call('HGET', KEYS[2], 'lock')
local lockUntil = tonumber(redis.call('HGET', KEYS[2], 'lockUntil') or '0')
if lock and lock ~= '' and lockUntil > now then
  return {'busy', tostring(lockUntil - now), '-1'}
end
local stale = tonumber(ARGV[6])
for i = 1, 64 do
  local head = redis.call('LINDEX', KEYS[1], 0)
  if not head then return {'not_head', '-1', '-1'} end
  if head == ARGV[1] then break end
  local raw = redis.call('GET', ARGV[4] .. head)
  local keep = false
  if raw then
    local st, en = string.match(raw, '^([^:]+):([^:]+):')
    if st == 'waiting' and en and (now - tonumber(en)) <= stale then keep = true end
  end
  if keep then
    local pos = redis.call('LPOS', KEYS[1], ARGV[1])
    return {'not_head', '-1', tostring(pos or -1)}
  end
  redis.call('LPOP', KEYS[1])
end
local head = redis.call('LINDEX', KEYS[1], 0)
if head ~= ARGV[1] then
  local pos = redis.call('LPOS', KEYS[1], ARGV[1])
  return {'not_head', '-1', tostring(pos or -1)}
end
local rawMe = redis.call('GET', KEYS[3])
if not rawMe then
  redis.call('LREM', KEYS[1], 1, ARGV[1])
  return {'expired', '-1', '-1'}
end
local stMe, enMe = string.match(rawMe, '^([^:]+):([^:]+):')
if stMe ~= 'waiting' or not enMe then
  redis.call('LREM', KEYS[1], 1, ARGV[1])
  return {'invalid', '-1', '-1'}
end
if (now - tonumber(enMe)) > stale then
  redis.call('LREM', KEYS[1], 1, ARGV[1])
  return {'expired', '-1', '-1'}
end
local last = tonumber(redis.call('HGET', KEYS[2], 'lastDispatchAt') or '0')
local nextAt = last + tonumber(ARGV[3])
if now < nextAt then
  return {'wait', tostring(nextAt - now), '0'}
end
redis.call('LPOP', KEYS[1])
redis.call('HSET', KEYS[2], 'lock', ARGV[1], 'lockUntil', tostring(now + tonumber(ARGV[2])), 'lastDispatchAt', tostring(now))
redis.call('SET', KEYS[3], 'processing:' .. tostring(now) .. ':0', 'PX', ARGV[5])
return {'ok', tostring(now), '0'}
`,
};

/**
 * Extend the lease of the ticket that currently holds the dispatch lock.
 * KEYS: [dispatchHash, metaKey]
 * ARGV: [ticket, leaseMs, metaTtlMs]
 */
export const queueHeartbeatScript: Script = {
  id: 'queueHeartbeat',
  source: `
local lock = redis.call('HGET', KEYS[1], 'lock')
if lock ~= ARGV[1] then return 0 end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('HSET', KEYS[1], 'lockUntil', tostring(now + tonumber(ARGV[2])))
if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('PEXPIRE', KEYS[2], ARGV[3]) end
return 1
`,
};

/**
 * Release the dispatch lock (only if held by this ticket) and record outcome.
 * KEYS: [dispatchHash, metaKey]
 * ARGV: [ticket, finalState, metaTtlMs]
 */
export const queueReleaseScript: Script = {
  id: 'queueRelease',
  source: `
local lock = redis.call('HGET', KEYS[1], 'lock')
if lock == ARGV[1] then
  redis.call('HDEL', KEYS[1], 'lock')
  redis.call('HDEL', KEYS[1], 'lockUntil')
end
local raw = redis.call('GET', KEYS[2])
if raw then
  local st, en, cc = string.match(raw, '^([^:]+):([^:]+):([^:]+)$')
  if st then
    redis.call('SET', KEYS[2], ARGV[2] .. ':' .. en .. ':' .. cc, 'PX', ARGV[3])
  end
end
return 1
`,
};

/**
 * Cancel a ticket: remove it from the waiting list, or flag an active request
 * so its stream stops cooperatively.
 * KEYS: [queueList, dispatchHash, metaKey]
 * ARGV: [ticket, metaTtlMs]
 */
export const queueCancelScript: Script = {
  id: 'queueCancel',
  source: `
redis.call('LREM', KEYS[1], 0, ARGV[1])
local raw = redis.call('GET', KEYS[3])
if not raw then return {'missing'} end
local st, en, cc = string.match(raw, '^([^:]+):([^:]+):([^:]+)$')
if not st then return {'missing'} end
if st == 'waiting' then
  redis.call('SET', KEYS[3], 'cancelled:' .. en .. ':0', 'PX', ARGV[2])
  return {'cancelled'}
end
if st == 'processing' then
  redis.call('SET', KEYS[3], 'processing:' .. en .. ':1', 'PX', ARGV[2])
  return {'cancelling'}
end
return {st}
`,
};
