import type { SearchKeys } from '../secrets';
import { decodeHtmlEntities, normalizeDate } from './extract';
import { validateTargetUrl } from './ssrf';

export type ProviderId = 'tavily' | 'brave' | 'serper' | 'duckduckgo';
export type KeyedProviderId = Exclude<ProviderId, 'duckduckgo'>;

export type RawSearchResult = {
  title: string;
  url: string;
  snippet: string;
  publishedDate: string | null;
  content?: string;
};

const KEYED_ORDER: KeyedProviderId[] = ['tavily', 'brave', 'serper'];
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

export function isProviderId(v: unknown): v is ProviderId {
  return v === 'tavily' || v === 'brave' || v === 'serper' || v === 'duckduckgo';
}

function isKeyedProvider(v: unknown): v is KeyedProviderId {
  return v === 'tavily' || v === 'brave' || v === 'serper';
}

/** Providers usable right now. DuckDuckGo Lite needs no key and is always the final fallback. */
export function configuredProviders(keys: SearchKeys): ProviderId[] {
  const list: ProviderId[] = KEYED_ORDER.filter((p) => Boolean(keys[p]));
  list.push('duckduckgo');
  return list;
}

/**
 * Resolve the search provider for a request.
 * - an explicit admin choice must be available (key present, or DuckDuckGo)
 * - 'auto' uses SEARCH_PROVIDER when it is available, then the first keyed
 *   provider, then the keyless DuckDuckGo fallback
 */
export function resolveProvider(preferred: string, keys: SearchKeys): ProviderId | null {
  if (preferred === 'duckduckgo') return 'duckduckgo';
  if (isKeyedProvider(preferred)) return keys[preferred] ? preferred : null;
  const envPref = process.env.SEARCH_PROVIDER?.trim().toLowerCase();
  if (isKeyedProvider(envPref) && keys[envPref]) return envPref;
  if (envPref === 'duckduckgo') return 'duckduckgo';
  return KEYED_ORDER.find((p) => keys[p]) ?? 'duckduckgo';
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`search_http_${res.status}`);
  return res.json();
}

function cleanResult(raw: { title?: unknown; url?: unknown; snippet?: unknown; date?: unknown; content?: unknown }): RawSearchResult | null {
  if (typeof raw.url !== 'string') return null;
  const valid = validateTargetUrl(raw.url);
  if (!valid) return null;
  const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
  const snippet = typeof raw.snippet === 'string' ? raw.snippet.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  const content = typeof raw.content === 'string' && raw.content.trim() ? raw.content.trim().slice(0, 12000) : undefined;
  return {
    title: title || valid.hostname.replace(/^www\./, ''),
    url: valid.toString(),
    snippet,
    publishedDate: normalizeDate(raw.date),
    content,
  };
}

async function searchTavily(key: string, query: string, limit: number, timeoutMs: number): Promise<RawSearchResult[]> {
  const data = (await fetchJson(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        query,
        max_results: limit,
        search_depth: 'basic',
        topic: 'general',
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
    },
    timeoutMs,
  )) as { results?: { title?: string; url?: string; content?: string; published_date?: string | null }[] };
  const results = Array.isArray(data.results) ? data.results : [];
  return results
    .map((r) =>
      cleanResult({
        title: r.title,
        url: r.url,
        snippet: r.content,
        content: r.content,
        date: r.published_date ?? null,
      }),
    )
    .filter((r): r is RawSearchResult => r !== null)
    .slice(0, limit);
}

async function searchBrave(key: string, query: string, limit: number, timeoutMs: number): Promise<RawSearchResult[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(20, limit)}&text_decorations=false&extra_snippets=false&safesearch=moderate`;
  const data = (await fetchJson(
    url,
    { method: 'GET', headers: { Accept: 'application/json', 'X-Subscription-Token': key } },
    timeoutMs,
  )) as { web?: { results?: { title?: string; url?: string; description?: string; page_age?: string; age?: string }[] } };
  const results = Array.isArray(data.web?.results) ? data.web!.results : [];
  return results
    .map((r) =>
      cleanResult({
        title: r.title,
        url: r.url,
        snippet: r.description,
        date: r.page_age ?? r.age ?? null,
      }),
    )
    .filter((r): r is RawSearchResult => r !== null)
    .slice(0, limit);
}

async function searchSerper(key: string, query: string, limit: number, timeoutMs: number): Promise<RawSearchResult[]> {
  const data = (await fetchJson(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
      body: JSON.stringify({ q: query, num: Math.min(10, limit) }),
    },
    timeoutMs,
  )) as { organic?: { title?: string; link?: string; snippet?: string; date?: string }[] };
  const results = Array.isArray(data.organic) ? data.organic : [];
  return results
    .map((r) => cleanResult({ title: r.title, url: r.link, snippet: r.snippet, date: r.date ?? null }))
    .filter((r): r is RawSearchResult => r !== null)
    .slice(0, limit);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ');
}

function unwrapDuckDuckGoUrl(href: string): string {
  const decoded = decodeHtmlEntities(href.trim());
  let candidate = decoded.startsWith('//') ? `https:${decoded}` : decoded;
  if (candidate.startsWith('/')) candidate = `https://duckduckgo.com${candidate}`;
  try {
    const u = new URL(candidate);
    if (u.hostname.endsWith('duckduckgo.com') && u.pathname.startsWith('/l/')) {
      const target = u.searchParams.get('uddg');
      if (target) return target;
    }
  } catch {
    // keep original
  }
  return candidate;
}

/** Parse DuckDuckGo Lite HTML results (pure function so it can be tested offline). */
export function parseDuckDuckGoLite(html: string): RawSearchResult[] {
  const links: { url: string; title: string }[] = [];
  const snippets: string[] = [];
  const linkRe = /<a\b([^>]*class=['"]result-link['"][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const href = /href=['"]([^'"]+)['"]/i.exec(m[1])?.[1];
    if (!href) continue;
    const title = decodeHtmlEntities(stripTags(m[2])).replace(/\s+/g, ' ').trim();
    links.push({ url: unwrapDuckDuckGoUrl(href), title });
  }
  const snippetRe = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push(decodeHtmlEntities(stripTags(m[1])).replace(/\s+/g, ' ').trim());
  }
  return links
    .map((link, i) => cleanResult({ title: link.title, url: link.url, snippet: snippets[i] ?? '' }))
    .filter((r): r is RawSearchResult => r !== null);
}

/** Keyless fallback: DuckDuckGo Lite (server-side POST, no key needed). */
async function searchDuckDuckGo(query: string, limit: number, timeoutMs: number): Promise<RawSearchResult[]> {
  const res = await fetch('https://lite.duckduckgo.com/lite/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': BROWSER_UA,
    },
    body: `q=${encodeURIComponent(query)}&kl=us-en`,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`search_http_${res.status}`);
  const html = await res.text();
  return parseDuckDuckGoLite(html).slice(0, limit);
}

export async function runProviderSearch(
  provider: ProviderId,
  keys: SearchKeys,
  query: string,
  limit: number,
  timeoutMs: number,
): Promise<RawSearchResult[]> {
  if (provider === 'duckduckgo') return searchDuckDuckGo(query, limit, timeoutMs);
  const key = keys[provider];
  if (!key) throw new Error('provider_not_configured');
  if (provider === 'tavily') return searchTavily(key, query, limit, timeoutMs);
  if (provider === 'brave') return searchBrave(key, query, limit, timeoutMs);
  return searchSerper(key, query, limit, timeoutMs);
}
