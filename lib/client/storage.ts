import type { PublicSource, WebPreference } from '../types';

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  sources?: PublicSource[];
  stopped?: boolean;
  error?: boolean;
  errorCode?: string;
  errorMessage?: string;
  thinkingMs?: number;
};

const DB_NAME = 'axiom-chat';
const DB_VERSION = 1;
const STORE = 'state';
const CONVERSATION_KEY = 'conversation';
const PREFS_KEY = 'axiom:prefs';
export const MAX_EXCHANGES = 10;

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('idb_unavailable'));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e instanceof Error ? e : new Error('idb_open_failed'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('idb_open_failed'));
    req.onblocked = () => reject(new Error('idb_blocked'));
  });
}

function idbGet<T>(key: string): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => reject(req.error ?? new Error('idb_read_failed'));
        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('idb_read_failed'));
        };
      }),
  );
}

function idbSet(key: string, value: unknown): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          const err = tx.error ?? new Error('idb_write_failed');
          db.close();
          reject(err);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error('idb_write_failed'));
        };
      }),
  );
}

/** Keep only completed content: drop error placeholders and empty assistants, then the latest 10 exchanges. */
export function trimConversation(messages: StoredMessage[]): StoredMessage[] {
  const clean = messages.filter((m) => m.role === 'user' || (m.content.trim().length > 0 && !m.error));
  let trimmed = clean.slice(-(MAX_EXCHANGES * 2));
  while (trimmed.length > 0 && trimmed[0].role !== 'user') trimmed = trimmed.slice(1);
  if (trimmed.length > MAX_EXCHANGES * 2) {
    trimmed = trimmed.slice(-(MAX_EXCHANGES * 2));
    while (trimmed.length > 0 && trimmed[0].role !== 'user') trimmed = trimmed.slice(1);
  }
  return trimmed;
}

export async function loadConversation(): Promise<StoredMessage[]> {
  try {
    const data = await idbGet<{ messages?: StoredMessage[] }>(CONVERSATION_KEY);
    if (!data || !Array.isArray(data.messages)) return [];
    return data.messages.filter(
      (m) => m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    );
  } catch {
    return [];
  }
}

export async function saveConversation(messages: StoredMessage[]): Promise<void> {
  const trimmed = trimConversation(messages);
  await idbSet(CONVERSATION_KEY, { messages: trimmed, updatedAt: Date.now() });
}

export async function clearLocalData(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(CONVERSATION_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('idb_delete_failed'));
      };
    });
  } catch {
    // nothing stored
  }
  try {
    localStorage.removeItem(PREFS_KEY);
  } catch {
    // storage unavailable
  }
}

export type Prefs = { webMode: WebPreference };

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Prefs>;
      if (parsed.webMode === 'auto' || parsed.webMode === 'on' || parsed.webMode === 'off') {
        return { webMode: parsed.webMode };
      }
    }
  } catch {
    // ignore malformed prefs
  }
  return { webMode: 'auto' };
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // storage unavailable or full
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function conversationToMarkdown(messages: StoredMessage[]): string {
  const now = new Date();
  const lines: string[] = [
    '# AXIOM conversation',
    '',
    `Exported: ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    '',
  ];
  for (const m of messages) {
    if (m.role === 'user') {
      lines.push('## You', '', m.content.trim(), '');
    } else {
      if (!m.content.trim()) continue;
      lines.push('## AXIOM', '', m.content.trim(), '');
      if (m.stopped) lines.push('_Response stopped by the user._', '');
      if (m.sources && m.sources.length > 0) {
        lines.push('### Sources', '');
        for (const s of m.sources) {
          const date = s.publishedDate ? ` (${s.publishedDate})` : '';
          lines.push(`${s.index}. [${s.title}](${s.url}) — ${s.domain}${date}`);
        }
        lines.push('');
      }
    }
  }
  lines.push('---', '', '_AXIOM — Think clearly. Know better._', '');
  return lines.join('\n');
}

export function downloadMarkdown(messages: StoredMessage[]): void {
  const md = conversationToMarkdown(messages);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const a = document.createElement('a');
  a.href = url;
  a.download = `axiom-chat-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
