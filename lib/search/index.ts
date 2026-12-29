import type { AppConfig } from '../config';
import type { SearchKeys } from '../secrets';
import { recordSearch } from '../stats';
import type { KVDriver } from '../store/types';
import type { Source } from '../types';
import { extractReadableContent } from './extract';
import { fetchPageSafely } from './fetch-page';
import { resolveProvider, runProviderSearch, type ProviderId, type RawSearchResult } from './providers';
import { validateTargetUrl } from './ssrf';

export type SearchOutcome = {
  status: 'ok' | 'empty' | 'unavailable' | 'failed';
  provider: string | null;
  sources: Source[];
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Live web research: search the web via the configured provider, retrieve and
 * extract readable content from the top pages, and return numbered sources.
 * Never fabricates results: failures return an explicit status.
 */
export async function runWebSearch(
  query: string,
  config: AppConfig,
  opts: { kv?: KVDriver; keys: SearchKeys; signal?: AbortSignal },
): Promise<SearchOutcome> {
  const browsing = config.browsing;
  if (!browsing.enabled) return { status: 'unavailable', provider: null, sources: [] };

  const provider = resolveProvider(browsing.provider, opts.keys);
  if (!provider) return { status: 'unavailable', provider: null, sources: [] };

  let results: RawSearchResult[];
  try {
    results = await runProviderSearch(provider, opts.keys, query, browsing.maxResults, Math.max(3000, browsing.fetchTimeoutMs));
  } catch {
    if (opts.kv) await recordSearch(opts.kv, false);
    return { status: 'failed', provider, sources: [] };
  }

  if (results.length === 0) {
    if (opts.kv) await recordSearch(opts.kv, true);
    return { status: 'empty', provider, sources: [] };
  }

  const items = results.slice(0, browsing.maxResults);
  const pageLimit = Math.min(browsing.maxPages, items.length);

  const pages = await Promise.all(
    items.map(async (item, i) => {
      if (i >= pageLimit) return null;
      if (opts.signal?.aborted) return null;
      try {
        const valid = validateTargetUrl(item.url);
        if (!valid) return null;
        const page = await fetchPageSafely(valid.toString(), {
          timeoutMs: browsing.fetchTimeoutMs,
          signal: opts.signal,
        });
        const isPlain = page.contentType.startsWith('text/plain');
        const extracted = isPlain
          ? { title: '', text: page.body.slice(0, browsing.maxCharsPerPage).trim(), publishedDate: null }
          : extractReadableContent(page.body, browsing.maxCharsPerPage);
        if (extracted.text.length < 120) return null;
        return extracted.text;
      } catch {
        return null;
      }
    }),
  );

  const sources: Source[] = items.map((item, i) => {
    const index = i + 1;
    const extractedText = pages[i];
    let content: string;
    let contentSource: Source['contentSource'];
    let fetched = false;
    if (extractedText) {
      content = extractedText;
      contentSource = 'page';
      fetched = true;
    } else if (item.content && item.content.length > 20) {
      content = item.content.slice(0, browsing.maxCharsPerPage);
      contentSource = 'provider';
    } else {
      content = item.snippet.slice(0, browsing.maxCharsPerPage);
      contentSource = 'snippet';
    }
    return {
      index,
      title: item.title,
      url: item.url,
      domain: hostOf(item.url),
      publishedDate: item.publishedDate,
      snippet: item.snippet.slice(0, 400) || content.slice(0, 240),
      content: content.trim(),
      contentSource,
      fetched,
    };
  });

  if (opts.kv) await recordSearch(opts.kv, true);
  return { status: 'ok', provider, sources };
}

export function browsingAvailability(config: AppConfig, keys: SearchKeys): { enabled: boolean; provider: ProviderId | null; available: boolean } {
  const provider = resolveProvider(config.browsing.provider, keys);
  return { enabled: config.browsing.enabled, provider, available: Boolean(config.browsing.enabled && provider) };
}
