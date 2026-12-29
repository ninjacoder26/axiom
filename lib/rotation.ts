import type { AppConfig } from './config';
import { buildWireMessages, effectiveMaxOutput } from './context';
import { AppError, CancelledError } from './errors';
import { KEYS } from './keys';
import { getRotationStart, orderedPool, pickModel, setRotationNext } from './models';
import { recordRateLimitEvent, recordFailure, recordSuccess, setModelCooldown } from './stats';
import type { KVDriver } from './store/types';
import type { HistoryMessage } from './types';
import { GroqError, streamGroqCompletion } from './groq';

export type RotationOutcome = {
  model: string;
  promptTokens: number;
  completionTokens: number;
};

export type RotationOptions = {
  kv: KVDriver;
  config: AppConfig;
  apiKey: string;
  systemPrompt: string;
  history: HistoryMessage[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onModel?: (model: string) => void;
  // Test seam
  streamFn?: typeof streamGroqCompletion;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Map a Groq failure to the user-facing application error. */
function toAppError(err: GroqError): AppError {
  if (err.kind === 'fatal_auth') return new AppError('misconfigured');
  if (err.kind === 'rate_limit') return new AppError('rate_limited');
  if (err.kind === 'bad_request' || err.kind === 'context_length') return new AppError('bad_request');
  if (err.streamed) return new AppError('stream_interrupted');
  if (err.timeout) return new AppError('timeout');
  return new AppError('unavailable');
}

/**
 * Stream a reply with round-robin model selection, cooldown-aware fallbacks and
 * limited transient retries. Once visible text has been streamed, the model is
 * never switched (that would corrupt the answer).
 */
export async function streamWithRotation(opts: RotationOptions): Promise<RotationOutcome> {
  const { kv, config, apiKey, signal, onDelta } = opts;
  const streamFn = opts.streamFn ?? streamGroqCompletion;

  if (!apiKey) throw new AppError('misconfigured');
  const pool = orderedPool(config.models);
  if (pool.length === 0) throw new AppError('unavailable');

  const startIndex = await getRotationStart(kv, pool.length);
  const cooldowns: Record<string, number> = {};
  const now = Date.now();

  // Pick the next model; models that are cooling down are skipped via `cooldowns`.
  const attempted = new Set<string>();
  let lastError: GroqError | null = null;

  const maxModels = Math.min(pool.length, Math.max(1, config.models.maxRetriesPerRequest + 1));

  for (let attempt = 0; attempt < maxModels; attempt++) {
    // Refresh cooldown view from shared state before each pick so other requests' rate limits are respected.
    const rawStates = await kv.hgetall(KEYS.modelState).catch(() => ({}) as Record<string, string>);
    for (const [id, json] of Object.entries(rawStates)) {
      try {
        const parsed = JSON.parse(json) as { cooldownUntil?: number };
        if (parsed.cooldownUntil && parsed.cooldownUntil > now) cooldowns[id] = parsed.cooldownUntil;
      } catch {
        // ignore
      }
    }

    const selection = pickModel(pool, startIndex, attempted, cooldowns, now);
    if (!selection) break;
    const { entry, index } = selection;
    attempted.add(entry.id);
    opts.onModel?.(entry.id);

    const maxOutput = effectiveMaxOutput(entry, config.system.maxOutputTokens);
    const wire = buildWireMessages({ system: opts.systemPrompt, history: opts.history, entry, maxOutputTokens: maxOutput });
    if (!wire) {
      lastError = new GroqError({ kind: 'context_length', message: 'context_too_large_for_model' });
      continue;
    }

    let transientRetries = 0;
    for (;;) {
      try {
        const usage = await streamFn({
          apiKey,
          model: entry.id,
          messages: wire.messages,
          maxOutputTokens: wire.maxOutputTokens,
          timeoutMs: config.models.requestTimeoutMs,
          signal,
          onDelta,
        });
        const promptTokens = usage.promptTokens > 0 ? usage.promptTokens : Math.ceil(wire.messages.reduce((n, m) => n + m.content.length, 0) / 4);
        const completionTokens = usage.completionTokens > 0 ? usage.completionTokens : Math.ceil(usage.chars / 4);
        await setRotationNext(kv, index, pool.length);
        await recordSuccess(kv, entry.id, promptTokens, completionTokens);
        return { model: entry.id, promptTokens, completionTokens };
      } catch (err) {
        if (signal.aborted) throw new CancelledError();
        if (!(err instanceof GroqError)) throw new AppError('unavailable');
        lastError = err;

        if (err.kind === 'fatal_auth') throw new AppError('misconfigured');
        if (err.kind === 'bad_request') throw new AppError('bad_request');
        if (err.kind === 'context_length') {
          await recordFailure(kv, { model: entry.id });
          break; // try another model with a larger window
        }
        if (err.kind === 'rate_limit') {
          const cooldownMs = Math.min(Math.max(err.retryAfterMs ?? 0, config.models.cooldownRateLimitMs), 3_600_000);
          cooldowns[entry.id] = await setModelCooldown(kv, entry.id, cooldownMs, 'rate_limit');
          await recordRateLimitEvent(kv, entry.id);
          await recordFailure(kv, { model: entry.id });
          break; // never retry a rate-limited model in this request
        }
        if (err.kind === 'model_unavailable') {
          cooldowns[entry.id] = await setModelCooldown(kv, entry.id, config.models.cooldownErrorMs, 'unavailable');
          await recordFailure(kv, { model: entry.id });
          break; // fall back to the next model
        }
        // transient (network, timeout, 5xx)
        await recordFailure(kv, { model: entry.id });
        if (err.streamed) throw new AppError('stream_interrupted');
        if (transientRetries < 1) {
          transientRetries++;
          await sleep(350 + Math.floor(Math.random() * 250));
          if (signal.aborted) throw new CancelledError();
          continue; // one quick retry on the same model
        }
        cooldowns[entry.id] = await setModelCooldown(kv, entry.id, config.models.cooldownErrorMs, 'transient');
        break; // then fall back to the next model
      }
    }
  }

  throw toAppError(lastError ?? new GroqError({ kind: 'transient', message: 'no_model_available' }));
}
