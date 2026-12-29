import { afterEach, describe, expect, it } from 'vitest';
import { configuredProviders, parseDuckDuckGoLite, resolveProvider } from '@/lib/search/providers';

const NONE = { tavily: null, brave: null, serper: null };

const DDG_HTML = `
<table>
  <tr><td>1.</td><td><a rel="nofollow" href="https://example.com/news" class='result-link'>Example &amp; News</a></td></tr>
  <tr><td></td><td class='result-snippet'>First result <b>snippet</b> text.</td></tr>
  <tr><td>2.</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Fguide%3Fa%3D1&rut=abc" class='result-link'>Second result</a></td></tr>
  <tr><td></td><td class='result-snippet'>Second snippet.</td></tr>
  <tr><td>3.</td><td><a rel="nofollow" href="http://127.0.0.1/secret" class='result-link'>Blocked internal</a></td></tr>
  <tr><td></td><td class='result-snippet'>Should be dropped by URL validation.</td></tr>
</table>`;

describe('search provider resolution', () => {
  const savedProvider = process.env.SEARCH_PROVIDER;
  afterEach(() => {
    if (savedProvider === undefined) delete process.env.SEARCH_PROVIDER;
    else process.env.SEARCH_PROVIDER = savedProvider;
  });

  it('always offers the keyless DuckDuckGo fallback', () => {
    expect(configuredProviders(NONE)).toEqual(['duckduckgo']);
    expect(configuredProviders({ tavily: 't', brave: 'b', serper: null })).toEqual(['tavily', 'brave', 'duckduckgo']);
    expect(resolveProvider('auto', NONE)).toBe('duckduckgo');
    expect(resolveProvider('duckduckgo', NONE)).toBe('duckduckgo');
  });

  it('prefers keyed providers in auto mode and respects explicit choices', () => {
    delete process.env.SEARCH_PROVIDER;
    const keys = { tavily: null, brave: 'b', serper: 's' };
    expect(resolveProvider('auto', keys)).toBe('brave');
    expect(resolveProvider('serper', keys)).toBe('serper');
    // explicit provider without a key is unavailable instead of silently switching
    expect(resolveProvider('tavily', keys)).toBeNull();
    // an env preference is used when its key exists
    process.env.SEARCH_PROVIDER = 'serper';
    expect(resolveProvider('auto', keys)).toBe('serper');
    process.env.SEARCH_PROVIDER = 'tavily';
    expect(resolveProvider('auto', keys)).toBe('brave');
  });
});

describe('DuckDuckGo Lite parser', () => {
  it('extracts titles, urls and snippets, unwraps redirects and drops unsafe urls', () => {
    const results = parseDuckDuckGoLite(DDG_HTML);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ title: 'Example & News', url: 'https://example.com/news', snippet: 'First result snippet text.' });
    expect(results[1]).toMatchObject({ title: 'Second result', url: 'https://docs.example.org/guide?a=1', snippet: 'Second snippet.' });
    expect(results.some((r) => r.url.includes('127.0.0.1'))).toBe(false);
  });

  it('returns an empty list for non-result pages', () => {
    expect(parseDuckDuckGoLite('<html><body>No results</body></html>')).toEqual([]);
  });
});
