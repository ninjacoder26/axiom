export type Source = {
  index: number;
  title: string;
  url: string;
  domain: string;
  publishedDate: string | null;
  snippet: string;
  content: string;
  contentSource: 'page' | 'provider' | 'snippet';
  fetched: boolean;
};

export type PublicSource = {
  index: number;
  title: string;
  url: string;
  domain: string;
  publishedDate: string | null;
  snippet: string;
};

export type ChatRole = 'user' | 'assistant';

export type HistoryMessage = { role: ChatRole; content: string };

export type WireMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type WebPreference = 'auto' | 'on' | 'off';

export type ApiErrorBody = { error: { code: string; message: string } };

export function toPublicSource(s: Source): PublicSource {
  return {
    index: s.index,
    title: s.title,
    url: s.url,
    domain: s.domain,
    publishedDate: s.publishedDate,
    snippet: s.snippet,
  };
}
