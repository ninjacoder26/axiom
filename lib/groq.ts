import type { WireMessage } from './types';

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export type GroqErrorKind = 'rate_limit' | 'model_unavailable' | 'transient' | 'fatal_auth' | 'context_length' | 'bad_request';

export class GroqError extends Error {
  readonly kind: GroqErrorKind;
  readonly status: number | null;
  readonly providerCode: string | null;
  readonly retryAfterMs: number | undefined;
  readonly streamed: boolean;
  readonly timeout: boolean;

  constructor(opts: {
    kind: GroqErrorKind;
    message: string;
    status?: number | null;
    providerCode?: string | null;
    retryAfterMs?: number;
    streamed?: boolean;
    timeout?: boolean;
  }) {
    super(opts.message);
    this.name = 'GroqError';
    this.kind = opts.kind;
    this.status = opts.status ?? null;
    this.providerCode = opts.providerCode ?? null;
    this.retryAfterMs = opts.retryAfterMs;
    this.streamed = opts.streamed ?? false;
    this.timeout = opts.timeout ?? false;
  }
}

/** Model-specific parameters so reasoning models answer directly and quickly. */
export function groqModelParams(modelId: string): Record<string, unknown> {
  if (/^openai\/gpt-oss/i.test(modelId)) return { reasoning_effort: 'low' };
  if (/qwen/i.test(modelId)) return { reasoning_effort: 'none' };
  return {};
}

export type GroqModelInfo = {
  id: string;
  context_window?: number;
  max_completion_tokens?: number;
  owned_by?: string;
  active?: boolean;
};

export async function listGroqModels(apiKey: string): Promise<GroqModelInfo[]> {
  let res: Response;
  try {
    res = await fetch(`${GROQ_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', 'User-Agent': 'Axiom/1.0' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new GroqError({ kind: 'transient', message: 'model_discovery_unreachable' });
  }
  if (!res.ok) {
    throw new GroqError({ kind: res.status === 401 || res.status === 403 ? 'fatal_auth' : 'transient', status: res.status, message: 'model_discovery_failed' });
  }
  const data = (await res.json().catch(() => null)) as { data?: GroqModelInfo[] } | null;
  if (!data || !Array.isArray(data.data)) throw new GroqError({ kind: 'transient', message: 'model_discovery_bad_payload' });
  return data.data;
}

/** Parse values like "7.66s", "2m59.56s", "1h2m3s" into milliseconds. */
export function parseDurationMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let total = 0;
  let matched = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    matched = true;
    const n = Number(m[1]);
    if (m[2] === 'ms') total += n;
    else if (m[2] === 's') total += n * 1000;
    else if (m[2] === 'm') total += n * 60_000;
    else if (m[2] === 'h') total += n * 3_600_000;
  }
  return matched ? Math.round(total) : undefined;
}

function retryAfterFromHeaders(headers: Headers): number | undefined {
  const direct = parseDurationMs(headers.get('retry-after'));
  if (direct !== undefined) return direct;
  const reset = parseDurationMs(headers.get('x-ratelimit-reset-requests'));
  if (reset !== undefined) return reset;
  const resetTokens = parseDurationMs(headers.get('x-ratelimit-reset-tokens'));
  if (resetTokens !== undefined) return resetTokens;
  return undefined;
}

function classifyHttpError(status: number, code: string, message: string, headers: Headers): GroqError {
  const lower = message.toLowerCase();
  const lowerCode = code.toLowerCase();
  const retry = retryAfterFromHeaders(headers);
  const base = { status, providerCode: code || null, retryAfterMs: retry, message: 'groq_error' };
  if (status === 401) return new GroqError({ ...base, kind: 'fatal_auth' });
  if (status === 403) {
    if (/model|permission|access/.test(lower)) return new GroqError({ ...base, kind: 'model_unavailable' });
    return new GroqError({ ...base, kind: 'fatal_auth' });
  }
  if (status === 429) return new GroqError({ ...base, kind: 'rate_limit' });
  if (status === 404) return new GroqError({ ...base, kind: 'model_unavailable' });
  if (status === 413) return new GroqError({ ...base, kind: 'rate_limit' });
  if (status === 400) {
    if (/model_decommissioned|model_not_found|decommissioned|does not exist|not supported|unsupported_model/.test(lowerCode + ' ' + lower)) {
      return new GroqError({ ...base, kind: 'model_unavailable' });
    }
    if (/context_length|context length|too many tokens|maximum context|reduce the length/.test(lowerCode + ' ' + lower)) {
      return new GroqError({ ...base, kind: 'context_length' });
    }
    return new GroqError({ ...base, kind: 'bad_request' });
  }
  if (status === 498) return new GroqError({ ...base, kind: 'rate_limit' });
  if (status >= 500) return new GroqError({ ...base, kind: 'transient' });
  return new GroqError({ ...base, kind: 'bad_request' });
}

function classifyStreamError(code: string, message: string): GroqError {
  const lower = (code + ' ' + message).toLowerCase();
  if (/rate.?limit|too many requests|quota/.test(lower)) return new GroqError({ kind: 'rate_limit', message: 'groq_stream_error', providerCode: code || null });
  if (/context|too many tokens/.test(lower)) return new GroqError({ kind: 'context_length', message: 'groq_stream_error', providerCode: code || null });
  if (/decommission|not found|does not exist/.test(lower)) return new GroqError({ kind: 'model_unavailable', message: 'groq_stream_error', providerCode: code || null });
  return new GroqError({ kind: 'transient', message: 'groq_stream_error', providerCode: code || null });
}

export type StreamUsage = { promptTokens: number; completionTokens: number; chars: number };

/**
 * Stream a chat completion from Groq (OpenAI-compatible SSE).
 * Reasoning deltas are ignored; only user-visible `content` is forwarded.
 */
export async function streamGroqCompletion(opts: {
  apiKey: string;
  model: string;
  messages: WireMessage[];
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  onDelta: (text: string) => void;
}): Promise<StreamUsage> {
  if (opts.signal.aborted) throw new GroqError({ kind: 'transient', message: 'aborted', streamed: false });

  const internal = new AbortController();
  let timedOut = false;
  let emitted = 0;
  const forwardAbort = () => internal.abort();
  opts.signal.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    internal.abort();
  }, opts.timeoutMs);

  const interrupted = (): GroqError => {
    if (opts.signal.aborted) return new GroqError({ kind: 'transient', message: 'aborted', streamed: emitted > 0 });
    return new GroqError({ kind: 'transient', message: timedOut ? 'timeout' : 'network', streamed: emitted > 0, timeout: timedOut });
  };

  try {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages: opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: Math.max(64, Math.round(opts.maxOutputTokens)),
      ...groqModelParams(opts.model),
    };

    let res: Response;
    try {
      res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'User-Agent': 'Axiom/1.0',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: internal.signal,
      });
    } catch {
      throw interrupted();
    }

    if (!res.ok) {
      let code = '';
      let message = '';
      try {
        const text = await res.text();
        const parsed = JSON.parse(text) as { error?: { code?: string; type?: string; message?: string } };
        code = parsed?.error?.code ?? parsed?.error?.type ?? '';
        message = parsed?.error?.message ?? '';
      } catch {
        // ignore unreadable error body
      }
      throw classifyHttpError(res.status, code, message, res.headers);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new GroqError({ kind: 'transient', message: 'no_stream', streamed: emitted > 0 });

    const decoder = new TextDecoder();
    let buffer = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let chars = 0;
    let done = false;

    const handleLine = (rawLine: string): void => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') {
        if (payload === '[DONE]') done = true;
        return;
      }
      let json: {
        error?: { code?: string; message?: string };
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: { delta?: { content?: string | null; reasoning?: string | null } }[];
      };
      try {
        json = JSON.parse(payload);
      } catch {
        return;
      }
      if (json.error) {
        const err = classifyStreamError(json.error.code ?? '', json.error.message ?? '');
        throw new GroqError({ ...err, streamed: emitted > 0 });
      }
      if (json.usage) {
        promptTokens = Number(json.usage.prompt_tokens ?? promptTokens) || promptTokens;
        completionTokens = Number(json.usage.completion_tokens ?? completionTokens) || completionTokens;
      }
      if (Array.isArray(json.choices)) {
        for (const choice of json.choices) {
          const text = choice?.delta?.content;
          if (typeof text === 'string' && text.length > 0) {
            emitted += text.length;
            chars += text.length;
            opts.onDelta(text);
          }
        }
      }
    };

    try {
      while (!done) {
        const { value, done: readDone } = await reader.read();
        if (readDone) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          handleLine(line);
          if (done) break;
        }
      }
      if (!done && buffer.trim()) handleLine(buffer);
      if (done) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
      }
    } catch (e) {
      if (e instanceof GroqError) throw e;
      throw interrupted();
    }

    return { promptTokens, completionTokens, chars };
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener('abort', forwardAbort);
  }
}
