import type { WebPreference } from '../types';

const EXPLICIT_RESEARCH =
  /\b(search (the )?(web|internet|online|for)|browse (the )?(web|internet|online)|look (it |this |that )?up( online| on the web)?|find (info|information|sources|results) (online|on the web)|cite (your )?sources|with sources|web search|google (it|this|for)|check online|latest on the web)\b/i;

const LIVE_TOPICS =
  /\b(latest|today|today's|tonight|yesterday|tomorrow|this (morning|afternoon|evening|week|month|year)|right now|currently|current|recent|recently|news|headlines?|breaking|live|price|prices|cost|costs|stock|stocks|share price|crypto|bitcoin|ethereum|exchange rate|weather|forecast|temperature|score|scores|winner|who won|election|poll|release date|released|out now|updated|newest|trending|schedule|fixtures|standings|who is the (current|new)|ceo of|president of|prime minister|time in|open now|near me|traffic|flight status|status of)\b/i;

const RECENT_YEARS = /\b(2025|2026|2027|2028|2029|203[0-9])\b/;

/** Heuristic: does this message need fresh information from the web? */
export function needsBrowsing(message: string, preference: WebPreference, autoBrowse: boolean): boolean {
  if (preference === 'off') return false;
  if (preference === 'on') return true;
  if (!autoBrowse) return false;
  const text = message.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  return EXPLICIT_RESEARCH.test(text) || LIVE_TOPICS.test(text) || RECENT_YEARS.test(text);
}

/** Turn a user message into a concise search query. */
export function buildSearchQuery(message: string): string {
  let q = message.replace(/\s+/g, ' ').trim();
  q = q.replace(
    /^(hey |hi |hello |please |can you |could you |would you |will you )*(search (the )?(web|internet|online) (for|about)?|browse (the )?(web|internet|online) (for|about)?|look up|google|find( me)?( some)? (info|information|sources|news)? (about|on)?|what('s| is) the latest (news|info|information)? (on|about)?|tell me the latest (news|info|information)? (on|about)?)\s+/i,
    '',
  );
  q = q.replace(/^["'`]+|["'`]+$/g, '').replace(/[?!.\s]+$/g, '').trim();
  if (q.length < 2) q = message.replace(/\s+/g, ' ').trim().slice(0, 300);
  return q.slice(0, 300);
}
