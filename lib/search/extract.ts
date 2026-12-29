export type ExtractedPage = { title: string; text: string; publishedDate: string | null };

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  laquo: '«',
  raquo: '»',
  times: '×',
  euro: '€',
  pound: '£',
  yen: '¥',
  deg: '°',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,10});/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      try {
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      } catch {
        return '';
      }
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      try {
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      } catch {
        return '';
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function normalizeDate(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (!s || s.length > 60) return null;
  // ISO-style dates keep their written calendar day (no timezone shift).
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s);
    const year = Number(s.slice(0, 4));
    if (!Number.isNaN(d.getTime()) && year >= 1990 && year <= 2100) return s.slice(0, 10);
  } else if (/\d{4}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const year = d.getFullYear();
      if (year >= 1990 && year <= 2100) {
        return `${year}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
    }
  }
  return s.slice(0, 40);
}

function cleanInline(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function extractTitle(html: string): string {
  const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html) ?? /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i.exec(html);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const raw = (title && cleanInline(title[1])) || (og && cleanInline(og[1])) || '';
  return raw.slice(0, 180);
}

function extractPublishedDate(html: string): string | null {
  const metaPatterns = [
    /<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate|publish-date|DC\.date\.issued|parsely-pub-date)["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate|publish-date|DC\.date\.issued|parsely-pub-date)["']/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
  ];
  for (const re of metaPatterns) {
    const m = re.exec(html);
    if (m && m[1]) {
      const normalized = normalizeDate(decodeHtmlEntities(m[1]));
      if (normalized) return normalized;
    }
  }
  return null;
}

/** Remove non-content regions and comments before text extraction. */
function stripNoise(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed|form|button|select|textarea|nav|footer|aside|dialog)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed|link|meta|input)\b[^>]*\/?>/gi, ' ');
}

/**
 * Extract readable text, title and publication date from an HTML page.
 * This is plain text processing — no scripts are ever executed.
 */
export function extractReadableContent(html: string, maxChars = 4000): ExtractedPage {
  const safeMax = Math.max(200, Math.min(maxChars, 20000));
  const title = extractTitle(html);
  const publishedDate = extractPublishedDate(html);
  const cleaned = stripNoise(html);
  const articleRegex = /<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi;
  const articles: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = articleRegex.exec(cleaned)) !== null) {
    if (m[1].length > 300) articles.push(m[1]);
  }
  let region = '';
  if (articles.length > 0) {
    region = articles.sort((a, b) => b.length - a.length)[0];
  } else {
    const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(cleaned);
    region = main && main[1].length > 300 ? main[1] : cleaned;
  }
  const text = decodeHtmlEntities(
    region
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|li|ul|ol|h[1-6]|tr|table|blockquote|pre|dt|dd|figcaption)\s*>/gi, '\n')
      .replace(/<(p|div|section|li|ul|ol|h[1-6]|tr|table|blockquote|pre|dt|dd|br)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 1)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let clipped = text;
  if (clipped.length > safeMax) {
    const cut = clipped.slice(0, safeMax);
    const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '));
    clipped = (lastBreak > safeMax * 0.6 ? cut.slice(0, lastBreak) : cut).trimEnd() + '…';
  }
  return { title, text: clipped, publishedDate };
}
