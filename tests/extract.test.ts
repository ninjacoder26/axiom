import { describe, expect, it } from 'vitest';
import { decodeHtmlEntities, extractReadableContent, normalizeDate } from '@/lib/search/extract';

describe('extractReadableContent', () => {
  const html = `<!doctype html>
<html>
<head>
  <title>Example &amp; News — Sample article</title>
  <meta property="article:published_time" content="2026-12-28T10:30:00Z" />
  <style>.hidden { display: none; }</style>
  <script>window.evil = "alert('xss')";</script>
</head>
<body>
  <nav><a href="/">Home</a><a href="/about">About</a></nav>
  <article>
    <h1>Big headline</h1>
    <p>First paragraph with <strong>bold</strong> text &amp; entities &mdash; and a <a href="/x">link</a>.</p>
    <script>stealCookies();</script>
    <p>Second paragraph &lt;tag&gt; stays as text.&#39; Quotes &#x27;work&#x27;.</p>
  </article>
  <footer>Copyright 2026 Example</footer>
</body>
</html>`;

  it('extracts title, date and readable article text without scripts or navigation', () => {
    const page = extractReadableContent(html, 2000);
    expect(page.title).toBe('Example & News — Sample article');
    expect(page.publishedDate).toBe('2026-12-28');
    expect(page.text).toContain('First paragraph with bold text & entities');
    expect(page.text).toContain('Second paragraph <tag> stays as text.');
    expect(page.text).toContain("Quotes 'work'");
    expect(page.text).not.toContain('window.evil');
    expect(page.text).not.toContain('stealCookies');
    expect(page.text).not.toContain('Copyright 2026');
    expect(page.text).not.toContain('<script');
  });

  it('falls back to JSON-LD datePublished and main region', () => {
    const page = extractReadableContent(
      `<html><head><script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-11-02T08:00:00+01:00"}</script></head>
       <body><main><p>Main content paragraph that is long enough to be useful for the model.</p></main></body></html>`,
      500,
    );
    expect(page.publishedDate).toBe('2026-11-02');
    expect(page.text).toContain('Main content paragraph');
  });

  it('truncates long text near the limit', () => {
    const long = `<article><p>${'word '.repeat(2000)}</p></article>`;
    const page = extractReadableContent(long, 300);
    expect(page.text.length).toBeLessThanOrEqual(310);
    expect(page.text.endsWith('…')).toBe(true);
  });

  it('handles empty input without throwing', () => {
    const page = extractReadableContent('', 500);
    expect(page.text).toBe('');
    expect(page.publishedDate).toBeNull();
  });
});

describe('entity decoding and date normalization', () => {
  it('decodes named and numeric entities', () => {
    expect(decodeHtmlEntities('a &amp; b &lt; c &#x2014; &#39;q&#39; &nbsp;')).toBe("a & b < c — 'q'  ");
  });

  it('normalizes dates to ISO days and keeps short human dates', () => {
    expect(normalizeDate('2026-12-29T15:04:05Z')).toBe('2026-12-29');
    expect(normalizeDate('2026-12-29T00:30:00+05:30')).toBe('2026-12-29');
    expect(normalizeDate('Dec 29, 2026')).toBe('2026-12-29');
    expect(normalizeDate('2 hours ago')).toBe('2 hours ago');
    expect(normalizeDate(null)).toBeNull();
    expect(normalizeDate('x'.repeat(100))).toBeNull();
  });
});
