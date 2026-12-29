import { z } from 'zod';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { getKV, getQueue } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ ticket: z.string().regex(/^[a-f0-9]{32}$/) });

/** Cancel a queued or in-flight request (used by the Stop button). */
export async function POST(req: Request) {
  try {
    const kv = getKV();
    const queue = getQueue();
    if (!kv || !queue) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 2048);
    if (!raw.ok) return errorResponse(400, 'invalid_request');
    const parsed = bodySchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request');
    const result = await queue.cancel(parsed.data.ticket, 60_000);
    return jsonResponse({ ok: true, result });
  } catch (err) {
    logError('api/chat/cancel', err);
    return errorResponse(500, 'server_error');
  }
}
