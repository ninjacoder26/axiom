import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import {
  DEFAULT_PERSONALITY_PROMPT,
  MAX_PROMPT_LENGTH,
  MIN_PROMPT_LENGTH,
  SAFETY_PROMPT,
  getPromptState,
  publishPrompt,
  resetPrompt,
  restorePrompt,
} from '@/lib/prompts';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const putSchema = z.object({
  content: z.string().min(MIN_PROMPT_LENGTH, `The prompt must be at least ${MIN_PROMPT_LENGTH} characters.`).max(MAX_PROMPT_LENGTH, `The prompt must be at most ${MAX_PROMPT_LENGTH} characters.`),
  note: z.string().max(120).optional(),
});

const postSchema = z.object({
  action: z.enum(['restore', 'reset']),
  versionId: z.string().max(80).optional(),
});

async function fullState() {
  const kv = getKV();
  if (!kv) return null;
  const state = await getPromptState(kv);
  return {
    current: state.current,
    versions: state.versions,
    defaultPrompt: DEFAULT_PERSONALITY_PROMPT,
    safetyPrompt: SAFETY_PROMPT,
    limits: { min: MIN_PROMPT_LENGTH, max: MAX_PROMPT_LENGTH },
  };
}

export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    const data = await fullState();
    if (!data) return errorResponse(503, 'queue_unavailable');
    return jsonResponse(data);
  } catch (err) {
    logError('api/admin/prompt', err);
    return errorResponse(500, 'server_error');
  }
}

export async function PUT(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 64_000);
    if (!raw.ok) return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request', raw.error === 'too_large' ? 'The prompt is too large.' : undefined);
    const parsed = putSchema.safeParse(raw.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errorResponse(400, 'invalid_request', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid prompt.');
    }
    await publishPrompt(kv, parsed.data.content, 'manual', parsed.data.note?.trim() || 'Published from admin panel');
    const data = await fullState();
    return jsonResponse(data);
  } catch (err) {
    logError('api/admin/prompt', err);
    return errorResponse(500, 'server_error');
  }
}

export async function POST(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 4096);
    if (!raw.ok) return errorResponse(400, 'invalid_request');
    const parsed = postSchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request');
    if (parsed.data.action === 'reset') {
      await resetPrompt(kv);
    } else {
      if (!parsed.data.versionId) return errorResponse(400, 'invalid_request', 'A version id is required.');
      const restored = await restorePrompt(kv, parsed.data.versionId);
      if (!restored) return errorResponse(404, 'not_found', 'That version no longer exists.');
    }
    const data = await fullState();
    return jsonResponse(data);
  } catch (err) {
    logError('api/admin/prompt', err);
    return errorResponse(500, 'server_error');
  }
}
