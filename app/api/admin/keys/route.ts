import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { GroqError, listGroqModels } from '@/lib/groq';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { getResolvedSecrets, getSecretsView, updateStoredSecrets, validateSecretValue, type SecretField } from '@/lib/secrets';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const keySchema = z.union([z.string().max(400), z.null()]);

const putSchema = z
  .object({
    groqApiKey: keySchema.optional(),
    tavilyApiKey: keySchema.optional(),
    braveApiKey: keySchema.optional(),
    serperApiKey: keySchema.optional(),
  })
  .strict();

const postSchema = z.object({ action: z.literal('test_groq') });

/** Keys are write-only from the browser: this endpoint never returns full key values. */
export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const view = await getSecretsView(kv);
    return jsonResponse({ keys: view });
  } catch (err) {
    logError('api/admin/keys', err);
    return errorResponse(500, 'server_error');
  }
}

export async function PUT(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 8192);
    if (!raw.ok) return errorResponse(raw.error === 'too_large' ? 413 : 400, 'invalid_request');
    const parsed = putSchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request', 'Invalid key data.');

    const patch: Partial<Record<SecretField, string | null | undefined>> = {};
    for (const field of ['groqApiKey', 'tavilyApiKey', 'braveApiKey', 'serperApiKey'] as SecretField[]) {
      const incoming = parsed.data[field];
      if (incoming === undefined) continue;
      if (incoming === null) {
        patch[field] = null;
        continue;
      }
      const cleaned = incoming.trim();
      if (!cleaned) continue; // empty field means "leave unchanged"
      const valid = validateSecretValue(cleaned);
      if (!valid) {
        return errorResponse(400, 'invalid_request', `${labelFor(field)} does not look like a valid API key. Keys must be 8–400 characters with no spaces.`);
      }
      patch[field] = valid;
    }

    // Verify a new Groq key before saving it so a typo cannot take chat offline.
    if (typeof patch.groqApiKey === 'string') {
      try {
        const models = await listGroqModels(patch.groqApiKey);
        if (models.length === 0) return errorResponse(400, 'invalid_request', 'Groq accepted the key but returned no models. Key not saved.');
      } catch (err) {
        if (err instanceof GroqError && err.kind === 'fatal_auth') {
          return errorResponse(400, 'invalid_request', 'Groq rejected this API key. Check it and try again.');
        }
        return errorResponse(502, 'unavailable', 'Could not reach Groq to verify the key. Nothing was changed; try again shortly.');
      }
    }

    try {
      await updateStoredSecrets(kv, patch);
    } catch (err) {
      if (err instanceof Error && err.message === 'invalid_secret_value') {
        return errorResponse(400, 'invalid_request', 'One of the keys is not valid.');
      }
      throw err;
    }
    const view = await getSecretsView(kv);
    return jsonResponse({ keys: view });
  } catch (err) {
    logError('api/admin/keys', err);
    return errorResponse(500, 'server_error');
  }
}

function labelFor(field: SecretField): string {
  switch (field) {
    case 'groqApiKey':
      return 'The Groq API key';
    case 'tavilyApiKey':
      return 'The Tavily API key';
    case 'braveApiKey':
      return 'The Brave Search API key';
    default:
      return 'The Serper API key';
  }
}

/** Test the currently resolved Groq key without changing anything. */
export async function POST(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv, { mutating: true });
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const raw = await readJson(req, 2048);
    if (!raw.ok) return errorResponse(400, 'invalid_request');
    const parsed = postSchema.safeParse(raw.data);
    if (!parsed.success) return errorResponse(400, 'invalid_request');
    const resolved = await getResolvedSecrets(kv);
    if (!resolved.groqApiKey) return errorResponse(400, 'invalid_request', 'No Groq API key is set.');
    try {
      const models = await listGroqModels(resolved.groqApiKey);
      return jsonResponse({ ok: true, modelCount: models.length });
    } catch (err) {
      if (err instanceof GroqError && err.kind === 'fatal_auth') return errorResponse(400, 'invalid_request', 'Groq rejected the current API key.');
      return errorResponse(502, 'unavailable', 'Could not reach Groq right now.');
    }
  } catch (err) {
    logError('api/admin/keys', err);
    return errorResponse(500, 'server_error');
  }
}
