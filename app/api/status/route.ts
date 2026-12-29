import { getConfig } from '@/lib/config';
import { errorResponse, jsonResponse, logError } from '@/lib/http';
import { getResolvedSecrets } from '@/lib/secrets';
import { browsingAvailability } from '@/lib/search';
import { getKV } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public runtime flags for the chat UI (no secrets, no model names, no internal details). */
export async function GET() {
  try {
    const kv = getKV();
    if (!kv) {
      return jsonResponse({
        maintenanceMode: false,
        publicAccess: true,
        browsing: { enabled: false, available: false },
        serviceAvailable: false,
      });
    }
    const config = await getConfig(kv);
    const secrets = await getResolvedSecrets(kv);
    const browse = browsingAvailability(config, secrets.search);
    return jsonResponse({
      maintenanceMode: config.system.maintenanceMode,
      publicAccess: config.system.publicAccess,
      browsing: { enabled: browse.enabled, available: browse.available },
      serviceAvailable: true,
    });
  } catch (err) {
    logError('api/status', err);
    return errorResponse(500, 'server_error');
  }
}
