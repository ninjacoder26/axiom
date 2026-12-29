import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { getConfig } from '@/lib/config';
import { CancelledError, AppError, userMessageFor } from '@/lib/errors';
import { errorResponse, getClientIp, hashIp, logError, readJson, sleep } from '@/lib/http';
import { getCurrentPrompt, buildSystemPrompt, type BrowseContext } from '@/lib/prompts';
import { checkRateLimit } from '@/lib/rate-limit';
import { streamWithRotation } from '@/lib/rotation';
import { runWebSearch } from '@/lib/search';
import { buildSearchQuery, needsBrowsing } from '@/lib/search/decision';
import { getResolvedSecrets } from '@/lib/secrets';
import { recordFailure, recordRequest } from '@/lib/stats';
import { getKV, getQueue } from '@/lib/store';
import { toPublicSource, type HistoryMessage, type WebPreference } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_BODY_BYTES = 200_000;

const bodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(16000),
      }),
    )
    .min(1)
    .max(21),
  webSearch: z.enum(['auto', 'on', 'off']).optional(),
  ticket: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
});

type StreamEvent = { event: string; data: unknown };

function sseFormat(e: StreamEvent): string {
  return `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;
}

/**
 * Main chat endpoint (SSE).
 *
 * 1. Validates the request and enqueues an opaque ticket (or re-attaches to one).
 * 2. Waits in the global FIFO queue until this ticket may acquire the single
 *    Groq dispatch slot (one active request, global minimum interval).
 * 3. Optionally runs live web research (search + page retrieval) server-side.
 * 4. Streams the Groq response with model rotation and fallbacks.
 *
 * Conversation content is never stored or logged; it exists only in memory for
 * the duration of this request.
 */
export async function POST(req: NextRequest) {
  try {
    const kv = getKV();
    const queue = getQueue();
    if (!kv || !queue) {
      return errorResponse(503, 'queue_unavailable', userMessageFor('queue_unavailable'));
    }
    const secrets = await getResolvedSecrets(kv);
    const apiKey = secrets.groqApiKey;
    if (!apiKey) {
      return errorResponse(503, 'unavailable', userMessageFor('unavailable'));
    }

    const raw = await readJson(req, MAX_BODY_BYTES);
    if (!raw.ok) {
      return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request', raw.error === 'too_large' ? 'Your message is too long.' : userMessageFor('invalid_request'));
    }
    const parsed = bodySchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request', userMessageFor('invalid_request'));
    const body = parsed.data;
    const lastMessage = body.messages[body.messages.length - 1];
    if (!lastMessage || lastMessage.role !== 'user') return errorResponse(400, 'invalid_request', userMessageFor('invalid_request'));

    const config = await getConfig(kv);
    if (config.system.maintenanceMode) return errorResponse(503, 'maintenance', userMessageFor('maintenance'));
    if (!config.system.publicAccess) return errorResponse(403, 'restricted', userMessageFor('restricted'));

    const ipHash = hashIp(getClientIp(req));
    let ticket: string | null = body.ticket ?? null;

    if (ticket) {
      // Reconnect for an existing wait: refresh its TTL and confirm it is still waiting.
      const touched = await queue.touch(ticket, config.limits.ticketTtlMs);
      if (touched.state === 'gone' || touched.state === 'cancelled' || touched.state === 'done' || touched.state === 'failed') {
        return errorResponse(410, 'queue_expired', userMessageFor('queue_expired'));
      }
      if (touched.state !== 'waiting') {
        return errorResponse(409, 'busy', userMessageFor('busy'));
      }
    } else {
      const rl = await checkRateLimit(kv, ipHash, config.limits);
      if (!rl.allowed) {
        const message =
          rl.scope === 'minute'
            ? 'You are sending messages very quickly. Please wait a moment and try again.'
            : `You have reached the current request limit (${rl.scope}). Please try again later.`;
        return errorResponse(429, 'rate_limited', message, { 'Retry-After': String(rl.retryAfterSec) });
      }
      ticket = crypto.randomBytes(16).toString('hex');
      const enqueued = await queue.enqueue(ticket, {
        ttlMs: config.limits.ticketTtlMs,
        maxLen: config.limits.maxQueueLength,
        staleMs: config.limits.ticketTtlMs,
      });
      if (!enqueued.ok) return errorResponse(503, 'busy', userMessageFor('busy'));
      await recordRequest(kv);
    }
    const sessionTicket: string = ticket;

    const webPref: WebPreference = body.webSearch ?? 'auto';
    const wantsBrowse =
      webPref === 'on' || (webPref === 'auto' && needsBrowsing(lastMessage.content, webPref, config.browsing.autoBrowse));
    const wantBrowse = config.browsing.enabled && wantsBrowse;

    // Live research runs in parallel with the queue wait (search provider is not Groq).
    const searchAbort = new AbortController();
    let searchCap: ReturnType<typeof setTimeout> | null = null;
    let searchPromise: Promise<Awaited<ReturnType<typeof runWebSearch>> | null> | null = null;
    if (wantBrowse) {
      const query = buildSearchQuery(lastMessage.content);
      searchCap = setTimeout(() => searchAbort.abort(), Math.min(25_000, config.browsing.fetchTimeoutMs * 3 + 2000));
      searchPromise = runWebSearch(query, config, { kv, keys: secrets.search, signal: searchAbort.signal }).catch(() => null);
    }
    const promptPromise = getCurrentPrompt(kv).catch(() => null);

    const encoder = new TextEncoder();
    const streamAbort = new AbortController();
    let reading = true;
    let onDisconnect: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let acquired = false;
        let released = false;
        let modelUsed: string | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let cancelWatch: ReturnType<typeof setInterval> | null = null;

        const rawSend = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };
        const send = (event: string, data: unknown) => rawSend(sseFormat({ event, data }));
        const comment = (text: string) => rawSend(`: ${text}\n\n`);

        const safeRelease = async (state: 'done' | 'failed' | 'cancelled') => {
          if (released) return;
          released = true;
          if (acquired) await queue.release(sessionTicket, state, 60_000).catch(() => undefined);
        };

        const finalize = () => {
          if (!reading) return;
          reading = false;
          if (heartbeat) clearInterval(heartbeat);
          if (cancelWatch) clearInterval(cancelWatch);
          if (onDisconnect) req.signal.removeEventListener('abort', onDisconnect);
          if (searchCap) clearTimeout(searchCap);
          searchAbort.abort();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // stream already closed
            }
          }
        };

        onDisconnect = () => streamAbort.abort();
        if (req.signal.aborted) streamAbort.abort();
        else req.signal.addEventListener('abort', onDisconnect);

        void (async () => {
          try {
            send('status', { state: 'waiting', ticket: sessionTicket });
            const deadline = Date.now() + config.limits.waitTimeoutMs;
            let lastComment = Date.now();

            for (;;) {
              if (streamAbort.signal.aborted) throw new CancelledError();
              const acq = await queue.acquire(sessionTicket, {
                leaseMs: config.limits.lockLeaseMs,
                intervalMs: config.limits.queueIntervalMs,
                staleMs: config.limits.ticketTtlMs,
                metaTtlMs: config.limits.ticketTtlMs,
              });
              if (acq.ok) {
                acquired = true;
                break;
              }
              if (acq.reason === 'expired' || acq.reason === 'invalid') {
                send('error', { code: 'queue_expired', message: userMessageFor('queue_expired') });
                return;
              }
              if (Date.now() >= deadline) {
                // Ask the client to reconnect with the same ticket; place in line is kept.
                send('requeue', { ticket: sessionTicket });
                return;
              }
              if (Date.now() - lastComment > 8000) {
                comment('keep-alive');
                lastComment = Date.now();
              }
              const waitMs =
                acq.reason === 'wait'
                  ? Math.min(Math.max(acq.retryAfterMs, 120), 850)
                  : 450 + Math.floor(Math.random() * 250);
              await sleep(waitMs);
            }

            // We hold the single global Groq dispatch slot.
            send('status', { state: 'thinking', ticket: sessionTicket });
            heartbeat = setInterval(() => {
              void queue.heartbeat(sessionTicket, config.limits.lockLeaseMs, config.limits.ticketTtlMs).catch(() => undefined);
            }, 10_000);
            cancelWatch = setInterval(() => {
              void queue
                .isCancelled(sessionTicket)
                .then((cancelled) => {
                  if (cancelled) streamAbort.abort();
                })
                .catch(() => undefined);
            }, 2000);

            // Await live research if it was started.
            let browse: BrowseContext = { attempted: wantsBrowse, status: 'none', provider: null, sources: [] };
            if (wantBrowse) {
              const outcome = await searchPromise;
              if (!outcome) {
                browse = { attempted: true, status: 'failed', provider: null, sources: [] };
              } else {
                browse = { attempted: true, status: outcome.status, provider: outcome.provider, sources: outcome.sources };
              }
              if (browse.sources.length > 0) {
                send('sources', browse.sources.map(toPublicSource));
              }
            } else if (wantsBrowse) {
              browse = { attempted: true, status: 'unavailable', provider: null, sources: [] };
            }
            if (streamAbort.signal.aborted) throw new CancelledError();

            const prompt = await promptPromise;
            if (!prompt) throw new AppError('server_error');
            const systemPrompt = buildSystemPrompt(prompt.content, browse);
            const history: HistoryMessage[] = body.messages.map((m) => ({ role: m.role, content: m.content }));

            const outcome = await streamWithRotation({
              kv,
              config,
              apiKey,
              systemPrompt,
              history,
              signal: streamAbort.signal,
              onDelta: (text) => send('delta', { t: text }),
              onModel: (model) => {
                modelUsed = model;
              },
            });
            modelUsed = outcome.model;
            await safeRelease('done');
            // The model name stays internal: users never see which model answered.
            send('done', {});
          } catch (err) {
            if (err instanceof CancelledError || streamAbort.signal.aborted) {
              await safeRelease('cancelled');
              if (acquired) await recordFailure(kv, { cancelled: true, model: modelUsed ?? undefined }).catch(() => undefined);
              return;
            }
            const appErr = err instanceof AppError ? err : new AppError('server_error');
            await safeRelease('failed');
            if (acquired) await recordFailure(kv).catch(() => undefined);
            logError('api/chat.stream', err);
            send('error', { code: appErr.code, message: userMessageFor(appErr.code) });
          } finally {
            finalize();
          }
        })();
      },
      cancel() {
        streamAbort.abort();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err) {
    logError('api/chat', err);
    return errorResponse(500, 'server_error', userMessageFor('server_error'));
  }
}
