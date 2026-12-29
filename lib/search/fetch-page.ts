import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import { normalizeHostname, resolvePublicHost, validateTargetUrl } from './ssrf';

export class PageFetchError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'PageFetchError';
    this.code = code;
  }
}

export type FetchPageResult = { url: string; status: number; body: string; contentType: string };

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

function decodeBody(buffer: Buffer, contentType: string): string {
  const charset = /charset=([^;\s]+)/i.exec(contentType)?.[1]?.toLowerCase()?.replace(/["']/g, '') ?? 'utf-8';
  try {
    if (charset.includes('iso-8859') || charset.includes('latin1') || charset.includes('windows-1252')) {
      return new TextDecoder('windows-1252').decode(buffer);
    }
    return new TextDecoder('utf-8').decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

function requestOnce(
  url: URL,
  opts: { address: string; family: 4 | 6; timeoutMs: number },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const hostname = normalizeHostname(url);
    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? https : http;

    // Pin DNS to the pre-validated address so a second lookup cannot rebind to an internal IP.
    const pinnedLookup = ((_host: string, options: unknown, callback: unknown) => {
      let cb = callback as (...args: unknown[]) => void;
      let o: unknown = options;
      if (typeof options === 'function') {
        cb = options as typeof cb;
        o = {};
      }
      if (o && typeof o === 'object' && (o as { all?: boolean }).all) {
        cb(null, [{ address: opts.address, family: opts.family }]);
      } else {
        cb(null, opts.address, opts.family);
      }
    }) as unknown as net.LookupFunction;

    const req = mod.request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          Host: url.host,
          'User-Agent': 'Mozilla/5.0 (compatible; AxiomBot/1.0; +https://github.com/ninjacoder26/axiom)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
          'Accept-Language': 'en-US,en;q=0.8',
          'Accept-Encoding': 'identity',
        },
        lookup: pinnedLookup,
        agent: false,
        ...(isHttps ? { servername: hostname } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_BYTES) chunks.push(chunk);
          else {
            const remaining = MAX_BYTES - (total - chunk.length);
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            res.destroy();
          }
        });
        res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('close', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', () => reject(new PageFetchError('read_failed')));
      },
    );

    const timer = setTimeout(() => {
      req.destroy();
      reject(new PageFetchError('timeout'));
    }, opts.timeoutMs);

    req.on('error', () => {
      clearTimeout(timer);
      reject(new PageFetchError('request_failed'));
    });
    req.on('response', (res) => {
      res.once('end', () => clearTimeout(timer));
      res.once('close', () => clearTimeout(timer));
    });
    req.end();
  });
}

/**
 * Fetch a public webpage with SSRF protection:
 * - http/https only, standard ports, no credentials in URL
 * - hostname resolved and every address checked against private ranges
 * - DNS pinned to the validated address for the actual connection
 * - redirects followed manually (max 3) with full re-validation of every hop
 * - size and time limits, HTML/plain-text content only
 */
export async function fetchPageSafely(
  rawUrl: string,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<FetchPageResult> {
  const deadline = Date.now() + Math.max(2000, opts.timeoutMs);
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (opts.signal?.aborted) throw new PageFetchError('aborted');
    const url = validateTargetUrl(current);
    if (!url) throw new PageFetchError('blocked_url');
    let host;
    try {
      host = await resolvePublicHost(normalizeHostname(url));
    } catch (e) {
      throw new PageFetchError(e instanceof Error ? e.message : 'dns_failed');
    }
    const remaining = deadline - Date.now();
    if (remaining < 500) throw new PageFetchError('timeout');

    const res = await requestOnce(url, { address: host.address, family: host.family, timeoutMs: remaining });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      if (!location) throw new PageFetchError('bad_redirect');
      if (hop === MAX_REDIRECTS) throw new PageFetchError('too_many_redirects');
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, url);
      } catch {
        throw new PageFetchError('bad_redirect');
      }
      current = nextUrl.toString();
      continue;
    }

    if (res.status < 200 || res.status >= 300) throw new PageFetchError(`http_${res.status}`);
    const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
    if (!/^(text\/html|application\/xhtml\+xml|text\/plain)/.test(contentType)) {
      throw new PageFetchError('unsupported_content_type');
    }
    return {
      url: url.toString(),
      status: res.status,
      body: decodeBody(res.body, contentType),
      contentType,
    };
  }
  throw new PageFetchError('too_many_redirects');
}
