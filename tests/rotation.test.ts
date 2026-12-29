import { describe, expect, it } from 'vitest';
import { cloneConfig, DEFAULT_CONFIG, type AppConfig } from '@/lib/config';
import { AppError, CancelledError } from '@/lib/errors';
import { GroqError } from '@/lib/groq';
import { KEYS } from '@/lib/keys';
import { streamWithRotation, type RotationOptions } from '@/lib/rotation';
import { MemoryDriver } from '@/lib/store/memory';
import type { StreamUsage } from '@/lib/groq';

const A = 'model/a';
const B = 'model/b';
const C = 'model/c';

function makeConfig(overrides: Partial<AppConfig['models']> = {}): AppConfig {
  const cfg = cloneConfig(DEFAULT_CONFIG);
  cfg.models.pool = [
    { id: A, enabled: true, contextWindow: 131072, maxOutput: 4096 },
    { id: B, enabled: true, contextWindow: 131072, maxOutput: 4096 },
    { id: C, enabled: true, contextWindow: 131072, maxOutput: 4096 },
  ];
  cfg.models.defaultModel = A;
  cfg.models.maxRetriesPerRequest = 2;
  cfg.models.cooldownRateLimitMs = 60_000;
  cfg.models.cooldownErrorMs = 30_000;
  cfg.system.maxOutputTokens = 1024;
  Object.assign(cfg.models, overrides);
  return cfg;
}

type Call = { model: string; messages: { role: string; content: string }[] };

function runner(cfg: AppConfig, kv: MemoryDriver, behave: (call: Call, index: number) => Promise<StreamUsage> | StreamUsage, extra: Partial<RotationOptions> = {}) {
  const calls: Call[] = [];
  const deltas: string[] = [];
  const streamFn = async (opts: Parameters<NonNullable<RotationOptions['streamFn']>>[0]) => {
    const call = { model: opts.model, messages: opts.messages };
    calls.push(call);
    const res = await behave(call, calls.length - 1);
    if ((res as StreamUsage).chars === undefined) return res;
    opts.onDelta('ok');
    deltas.push('ok');
    return res;
  };
  const run = (signal = new AbortController().signal) =>
    streamWithRotation({
      kv,
      config: cfg,
      apiKey: 'test-key',
      systemPrompt: 'SYSTEM RULES\n\nPERSONALITY',
      history: [{ role: 'user', content: 'hello there' }],
      signal,
      onDelta: (t) => deltas.push(t),
      streamFn: streamFn as RotationOptions['streamFn'],
      ...extra,
    });
  return { calls, run, deltas };
}

const ok = (chars = 2): StreamUsage => ({ promptTokens: 11, completionTokens: 7, chars });

describe('model rotation and fallbacks', () => {
  it('rotates round-robin across enabled models and stores the pointer', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const { calls, run } = runner(cfg, kv, () => ok());
    const order: string[] = [];
    for (let i = 0; i < 4; i++) order.push((await run()).model);
    expect(order).toEqual([A, B, C, A]);
    expect(calls.map((c) => c.model)).toEqual([A, B, C, A]);
    expect(await kv.get(KEYS.modelRr)).toBe('1');
  });

  it('skips disabled models', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    cfg.models.pool[1].enabled = false;
    const { run } = runner(cfg, kv, () => ok());
    const order: string[] = [];
    for (let i = 0; i < 4; i++) order.push((await run()).model);
    expect(order).toEqual([A, C, A, C]);
  });

  it('falls back to the next model on a rate limit, applies cooldown and does not retry the limited model', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const { calls, run } = runner(cfg, kv, (call) => {
      if (call.model === A) throw new GroqError({ kind: 'rate_limit', message: 'limited', retryAfterMs: 3000 });
      return ok();
    });
    const first = await run();
    expect(first.model).toBe(B);
    expect(calls.map((c) => c.model)).toEqual([A, B]);

    const stats = await kv.hgetall(KEYS.stats);
    expect(stats.rateLimitEvents).toBe('1');
    expect(stats['m:model/a:rl']).toBe('1');
    expect(stats.success).toBe('1');
    expect(stats.failed).toBe('1');

    const state = JSON.parse((await kv.hgetall(KEYS.modelState))[A]);
    expect(state.cooldownUntil).toBeGreaterThan(Date.now() + 50_000); // max(retryAfter 3s, cooldown 60s)
    expect(state.lastErrorCode).toBe('rate_limit');

    // Next request starts after B → C; the cooling model is not called.
    const second = await run();
    expect(second.model).toBe(C);
    // Next starts at A, which is cooling, so it goes to B without calling A.
    const third = await run();
    expect(third.model).toBe(B);
    expect(calls.map((c) => c.model)).toEqual([A, B, C, B]);
  });

  it('uses Retry-After when it is longer than the base cooldown', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig({ cooldownRateLimitMs: 5000 });
    const { run } = runner(cfg, kv, (call) => {
      if (call.model === A) throw new GroqError({ kind: 'rate_limit', message: 'limited', retryAfterMs: 120_000 });
      return ok();
    });
    await run();
    const state = JSON.parse((await kv.hgetall(KEYS.modelState))[A]);
    expect(state.cooldownUntil).toBeGreaterThan(Date.now() + 110_000);
  });

  it('falls back on model_unavailable and marks a cooldown', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const { calls, run } = runner(cfg, kv, (call) => {
      if (call.model === A) throw new GroqError({ kind: 'model_unavailable', message: 'gone' });
      return ok();
    });
    expect((await run()).model).toBe(B);
    expect(calls.map((c) => c.model)).toEqual([A, B]);
    const state = JSON.parse((await kv.hgetall(KEYS.modelState))[A]);
    expect(state.lastErrorCode).toBe('unavailable');
    expect(state.cooldownUntil).toBeGreaterThan(Date.now());
  });

  it('retries a transient failure once on the same model, then falls back', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const flaky = runner(cfg, kv, (call, i) => {
      if (call.model === A && i === 0) throw new GroqError({ kind: 'transient', message: 'network' });
      return ok();
    });
    expect((await flaky.run()).model).toBe(A);
    expect(flaky.calls.map((c) => c.model)).toEqual([A, A]);

    const kv2 = new MemoryDriver();
    const brokenA = runner(cfg, kv2, (call) => {
      if (call.model === A) throw new GroqError({ kind: 'transient', message: 'network' });
      return ok();
    });
    expect((await brokenA.run()).model).toBe(B);
    expect(brokenA.calls.map((c) => c.model)).toEqual([A, A, B]);
  });

  it('stops on invalid credentials', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const { calls, run } = runner(cfg, kv, () => {
      throw new GroqError({ kind: 'fatal_auth', message: 'bad key' });
    });
    await expect(run()).rejects.toMatchObject({ code: 'misconfigured' });
    expect(calls).toHaveLength(1);
  });

  it('never switches models after visible content was streamed', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const calls: string[] = [];
    const streamFn = async (opts: { model: string; onDelta: (t: string) => void }) => {
      calls.push(opts.model);
      opts.onDelta('partial answer');
      throw new GroqError({ kind: 'transient', message: 'cut', streamed: true });
    };
    const err = await streamWithRotation({
      kv,
      config: cfg,
      apiKey: 'k',
      systemPrompt: 'S',
      history: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      streamFn: streamFn as RotationOptions['streamFn'],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('stream_interrupted');
    expect(calls).toEqual([A]);
  });

  it('falls back to a larger-context model when the prompt does not fit', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    cfg.models.pool[0] = { id: A, enabled: true, contextWindow: 1200, maxOutput: 512 };
    // A cannot fit this system prompt + message in its 1200-token window; B can.
    const { calls, run } = runner(cfg, kv, () => ok(), { systemPrompt: 'fixed rule '.repeat(1800) });
    expect((await run()).model).toBe(B);
    expect(calls.map((c) => c.model)).toEqual([B]);
  });

  it('reports busy/rate limited when every model is cooling down', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const until = JSON.stringify({ cooldownUntil: Date.now() + 60_000, lastErrorAt: Date.now(), lastErrorCode: 'rate_limit', lastOkAt: null });
    await kv.pipeline([
      ['HSET', KEYS.modelState, A, until],
      ['HSET', KEYS.modelState, B, until],
      ['HSET', KEYS.modelState, C, until],
    ]);
    const { calls, run } = runner(cfg, kv, () => ok());
    const err = await run().catch((e: unknown) => e);
    expect((err as AppError).code).toBe('unavailable');
    expect(calls).toHaveLength(0);
  });

  it('throws a cancellation error when the signal is aborted', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    const controller = new AbortController();
    const streamFn = async () => {
      controller.abort();
      throw new GroqError({ kind: 'transient', message: 'aborted' });
    };
    await expect(
      streamWithRotation({
        kv,
        config: cfg,
        apiKey: 'k',
        systemPrompt: 'S',
        history: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
        onDelta: () => undefined,
        streamFn: streamFn as RotationOptions['streamFn'],
      }),
    ).rejects.toBeInstanceOf(CancelledError);
  });

  it('trims older history when the context window is small', async () => {
    const kv = new MemoryDriver();
    const cfg = makeConfig();
    cfg.models.pool = [{ id: A, enabled: true, contextWindow: 900, maxOutput: 256 }];
    cfg.models.defaultModel = A;
    cfg.system.maxOutputTokens = 256;
    const seen: { role: string; content: string }[][] = [];
    const streamFn = async (opts: { messages: { role: string; content: string }[] }) => {
      seen.push(opts.messages);
      return ok();
    };
    await streamWithRotation({
      kv,
      config: cfg,
      apiKey: 'k',
      systemPrompt: 'short system prompt',
      history: [
        { role: 'user', content: 'old message '.repeat(150) },
        { role: 'assistant', content: 'old answer '.repeat(150) },
        { role: 'user', content: 'latest question' },
      ],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      streamFn: streamFn as RotationOptions['streamFn'],
    });
    expect(seen[0][0].role).toBe('system');
    expect(seen[0][seen[0].length - 1]).toEqual({ role: 'user', content: 'latest question' });
    expect(seen[0].some((m) => m.content.includes('old message'))).toBe(false);
  });
});
