import { afterEach, describe, expect, it, vi } from 'vitest';
import { GroqError, groqModelParams, parseDurationMs, streamGroqCompletion } from '@/lib/groq';

function sseResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const baseOpts = {
  apiKey: 'test-key',
  model: 'openai/gpt-oss-20b',
  messages: [{ role: 'user' as const, content: 'hi' }],
  maxOutputTokens: 256,
  timeoutMs: 5000,
  signal: new AbortController().signal,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Groq request helpers', () => {
  it('uses model-specific reasoning parameters', () => {
    expect(groqModelParams('openai/gpt-oss-120b')).toEqual({ reasoning_effort: 'low' });
    expect(groqModelParams('qwen/qwen3.8-27b')).toEqual({ reasoning_effort: 'none' });
    expect(groqModelParams('allam-2-7b')).toEqual({});
  });

  it('parses duration strings and numeric seconds', () => {
    expect(parseDurationMs('7')).toBe(7000);
    expect(parseDurationMs('1.5s')).toBe(1500);
    expect(parseDurationMs('2m59.56s')).toBe(179560);
    expect(parseDurationMs('1h2m3s')).toBe(3723000);
    expect(parseDurationMs('abc')).toBeUndefined();
    expect(parseDurationMs(null)).toBeUndefined();
  });
});

describe('streamGroqCompletion', () => {
  it('streams visible content only, ignores reasoning and reads usage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        'data: {"choices":[{"delta":{"role":"assistant","reasoning":"secret thoughts"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    let out = '';
    const usage = await streamGroqCompletion({ ...baseOpts, onDelta: (t) => { out += t; } });
    expect(out).toBe('Hello');
    expect(usage).toEqual({ promptTokens: 12, completionTokens: 5, chars: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const sent = JSON.parse(String((init as RequestInit).body));
    expect(sent.stream).toBe(true);
    expect(sent.reasoning_effort).toBe('low');
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer test-key' });
  });

  it('maps HTTP 429 to a rate-limit error with Retry-After', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } }), { status: 429, headers: { 'retry-after': '9' } })));
    await expect(streamGroqCompletion({ ...baseOpts, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'rate_limit', retryAfterMs: 9000 });
  });

  it('maps missing or decommissioned models to model_unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'The model `x` has been decommissioned', code: 'model_decommissioned' } }), { status: 404 })));
    await expect(streamGroqCompletion({ ...baseOpts, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'model_unavailable' });
  });

  it('maps context length and auth errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Please reduce the length of the messages', code: 'context_length_exceeded' } }), { status: 400 })));
    await expect(streamGroqCompletion({ ...baseOpts, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'context_length' });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })));
    await expect(streamGroqCompletion({ ...baseOpts, onDelta: () => undefined })).rejects.toMatchObject({ kind: 'fatal_auth' });
  });

  it('marks errors after partial output as streamed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse(['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', 'data: {"error":{"code":"server_error","message":"boom"}}\n\n'])));
    const err = await streamGroqCompletion({ ...baseOpts, onDelta: () => undefined }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GroqError);
    expect((err as GroqError).kind).toBe('transient');
    expect((err as GroqError).streamed).toBe(true);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(streamGroqCompletion({ ...baseOpts, signal: controller.signal, onDelta: () => undefined })).rejects.toBeInstanceOf(GroqError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
