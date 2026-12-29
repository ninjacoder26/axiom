import { requireAdmin } from '@/lib/auth';
import { browsingSectionSchema, getConfig, saveConfig, type AppConfig } from '@/lib/config';
import { errorResponse, jsonResponse, logError, readJson } from '@/lib/http';
import { getResolvedSecrets, type SearchKeys } from '@/lib/secrets';
import { configuredProviders, resolveProvider } from '@/lib/search/providers';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function browsingPayload(config: AppConfig, keys: SearchKeys) {
  return {
    ...config.browsing,
    configuredProviders: configuredProviders(keys),
    resolvedProvider: resolveProvider(config.browsing.provider, keys),
  };
}

export async function GET(req: Request) {
  try {
    const kv = getKV();
    const auth = await requireAdmin(req, kv);
    if (!auth.ok) return auth.response;
    if (!kv) return errorResponse(503, 'queue_unavailable');
    const [config, secrets] = await Promise.all([getConfig(kv), getResolvedSecrets(kv)]);
    return jsonResponse(browsingPayload(config, secrets.search));
  } catch (err) {
    logError('api/admin/browsing', err);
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
    const parsed = browsingSectionSchema.safeParse(raw.data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errorResponse(400, 'invalid_request', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid browsing settings.');
    }
    const config = await getConfig(kv);
    config.browsing = parsed.data;
    await saveConfig(kv, config);
    const secrets = await getResolvedSecrets(kv);
    return jsonResponse(browsingPayload(config, secrets.search));
  } catch (err) {
    logError('api/admin/browsing', err);
    return errorResponse(500, 'server_error');
  }
}
