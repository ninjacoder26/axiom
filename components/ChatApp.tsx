'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearLocalData,
  copyToClipboard,
  downloadMarkdown,
  loadConversation,
  loadPrefs,
  saveConversation,
  savePrefs,
  trimConversation,
  uid,
  type StoredMessage,
} from '@/lib/client/storage';
import type { ApiErrorBody, HistoryMessage, PublicSource, WebPreference } from '@/lib/types';
import {
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  PencilIcon,
  RefreshIcon,
  ShieldIcon,
  StopIcon,
  TrashIcon,
  XIcon,
} from './Icons';
import { Markdown } from './Markdown';

type Phase = 'idle' | 'waiting' | 'thinking' | 'streaming';

type RuntimeStatus = {
  maintenanceMode: boolean;
  publicAccess: boolean;
  browsing: { enabled: boolean; available: boolean };
  serviceAvailable: boolean;
};

const SUGGESTIONS = [
  'Search the web for today’s biggest technology news',
  'Explain why correlation does not imply causation',
  'Help me debug a JavaScript async bug',
  'What makes a strong first-principles argument?',
];

const WEB_CYCLE: Record<WebPreference, WebPreference> = { auto: 'on', on: 'off', off: 'auto' };
const WEB_DESCRIPTION: Record<WebPreference, string> = {
  auto: 'Web search: Auto. AXIOM searches when a question needs current information.',
  on: 'Web search: On. AXIOM always searches the web before answering.',
  off: 'Web search: Off. AXIOM uses its own knowledge only.',
};

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

function StatusDots() {
  return (
    <span className="inline-flex items-center pl-0.5" aria-hidden="true">
      <span className="thinking-dot" />
      <span className="thinking-dot" />
      <span className="thinking-dot" />
    </span>
  );
}

export function ChatApp() {
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [webMode, setWebMode] = useState<WebPreference>('auto');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [saveWarning, setSaveWarning] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const messagesRef = useRef<StoredMessage[]>([]);
  const phaseRef = useRef<Phase>('idle');
  const webModeRef = useRef<WebPreference>('auto');
  const abortRef = useRef<AbortController | null>(null);
  const ticketRef = useRef<string | null>(null);
  const stopRequestedRef = useRef(false);
  const scrollRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const forceScrollRef = useRef(false);

  const busy = phase !== 'idle';

  const applyMessages = useCallback((next: StoredMessage[]) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const setPhaseSafe = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const persistCurrent = useCallback(() => {
    const trimmed = trimConversation(messagesRef.current);
    if (trimmed.length !== messagesRef.current.length) applyMessages(trimmed);
    saveConversation(trimmed)
      .then(() => setSaveWarning(false))
      .catch(() => setSaveWarning(true));
  }, [applyMessages]);

  // Initial load: preferences, local conversation, public runtime flags.
  useEffect(() => {
    const prefs = loadPrefs();
    setWebMode(prefs.webMode);
    webModeRef.current = prefs.webMode;
    let active = true;
    loadConversation().then((stored) => {
      if (!active) return;
      if (stored.length > 0) applyMessages(stored);
      setHydrated(true);
    });
    fetch('/api/status', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: RuntimeStatus | null) => {
        if (active && data) setRuntime(data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [applyMessages]);

  // Abort in-flight work if the user leaves the page.
  useEffect(() => {
    return () => {
      const ticket = ticketRef.current;
      if (abortRef.current) {
        abortRef.current.abort();
        if (ticket) {
          try {
            void fetch('/api/chat/cancel', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ticket }),
              keepalive: true,
            }).catch(() => undefined);
          } catch {
            // ignore
          }
        }
      }
    };
  }, []);

  // Keep the newest content in view while streaming.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const shouldScroll = forceScrollRef.current || distance < 160 || phase === 'waiting';
    if (shouldScroll) {
      forceScrollRef.current = false;
      el.scrollTo({ top: el.scrollHeight, behavior: phase === 'streaming' ? 'auto' : 'smooth' });
    }
  }, [messages, phase]);

  const autoGrow = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, []);

  const updateAssistant = useCallback(
    (id: string, patch: Partial<StoredMessage>) => {
      const cur = messagesRef.current;
      const idx = cur.findIndex((m) => m.id === id);
      if (idx === -1) return;
      const next = cur.slice();
      next[idx] = { ...next[idx], ...patch };
      applyMessages(next);
    },
    [applyMessages],
  );

  const runChat = useCallback(
    async (history: HistoryMessage[], assistantId: string, startTicket?: string | null) => {
      const controller = new AbortController();
      abortRef.current = controller;
      stopRequestedRef.current = false;
      ticketRef.current = startTicket ?? null;
      let ticket: string | null = startTicket ?? null;

      let pendingDelta = '';
      let rafId: number | null = null;

      const flushDelta = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (!pendingDelta) return;
        const chunk = pendingDelta;
        pendingDelta = '';
        const cur = messagesRef.current;
        const idx = cur.findIndex((m) => m.id === assistantId);
        if (idx === -1) return;
        const next = cur.slice();
        next[idx] = { ...next[idx], content: next[idx].content + chunk, error: false };
        applyMessages(next);
      };
      const scheduleFlush = () => {
        if (rafId === null) rafId = requestAnimationFrame(flushDelta);
      };

      const markStopped = (message?: string) => {
        const cur = messagesRef.current.find((m) => m.id === assistantId);
        if (!cur) return;
        if (!cur.content.trim()) {
          if (message) updateAssistant(assistantId, { stopped: true, errorMessage: message });
          else updateAssistant(assistantId, { stopped: true });
        } else {
          updateAssistant(assistantId, { stopped: true, ...(message ? { errorMessage: message } : {}) });
        }
      };

      const markError = (message: string, code?: string) => {
        const cur = messagesRef.current.find((m) => m.id === assistantId);
        if (!cur) return;
        if (cur.content.trim()) {
          updateAssistant(assistantId, { stopped: true, errorMessage: message, errorCode: code });
        } else {
          updateAssistant(assistantId, { error: true, errorCode: code, errorMessage: message, content: '' });
        }
      };

      try {
        for (let round = 0; round < 80; round++) {
          if (controller.signal.aborted || stopRequestedRef.current) break;

          let res: Response;
          try {
            res = await fetch('/api/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                messages: history,
                webSearch: webModeRef.current,
                ...(ticket ? { ticket } : {}),
              }),
              signal: controller.signal,
            });
          } catch {
            if (controller.signal.aborted || stopRequestedRef.current) break;
            markError('Connection interrupted. Check your network connection and try again.', 'network');
            return;
          }

          if (!res.ok) {
            const data = (await res.json().catch(() => null)) as ApiErrorBody | null;
            const code = data?.error?.code ?? 'server_error';
            const message = data?.error?.message ?? 'Something went wrong. Please try again.';
            if (res.status === 410 || code === 'queue_expired') {
              ticket = null;
              ticketRef.current = null;
              setPhaseSafe('waiting');
              continue;
            }
            if (res.status === 409 && ticket) {
              await delay(900);
              continue;
            }
            markError(message, code);
            return;
          }

          if (!res.body) {
            markError('Something went wrong. Please try again.', 'server_error');
            return;
          }

          setBanner(null);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let requeue = false;
          let restart = false;
          let finished = false;
          let errored = false;

          const handleEvent = (event: string, data: unknown) => {
            if (event === 'status') {
              const d = data as { state?: string; ticket?: string } | null;
              if (d && typeof d.ticket === 'string' && /^[a-f0-9]{32}$/.test(d.ticket)) {
                ticket = d.ticket;
                ticketRef.current = ticket;
              }
              if (d?.state === 'waiting') setPhaseSafe('waiting');
              else if (d?.state === 'thinking') setPhaseSafe('thinking');
              else if (d?.state === 'streaming') setPhaseSafe('streaming');
            } else if (event === 'sources') {
              if (Array.isArray(data)) {
                updateAssistant(assistantId, { sources: data as PublicSource[] });
              }
            } else if (event === 'delta') {
              const d = data as { t?: string } | null;
              if (d && typeof d.t === 'string' && d.t) {
                pendingDelta += d.t;
                scheduleFlush();
              }
            } else if (event === 'requeue') {
              const d = data as { ticket?: string } | null;
              if (d && typeof d.ticket === 'string') {
                ticket = d.ticket;
                ticketRef.current = d.ticket;
              }
              requeue = true;
            } else if (event === 'done') {
              flushDelta();
              finished = true;
            } else if (event === 'error') {
              flushDelta();
              const d = data as { code?: string; message?: string } | null;
              const code = d?.code ?? 'server_error';
              if (code === 'queue_expired') {
                restart = true;
                ticket = null;
                ticketRef.current = null;
              } else {
                markError(d?.message ?? 'Something went wrong. Please try again.', code);
                errored = true;
              }
            }
          };

          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              let sep: number;
              while ((sep = buffer.indexOf('\n\n')) !== -1) {
                const block = buffer.slice(0, sep);
                buffer = buffer.slice(sep + 2);
                const ev = parseSseBlock(block);
                if (ev) handleEvent(ev.event, ev.data);
              }
            }
            if (buffer.trim()) {
              const ev = parseSseBlock(buffer);
              if (ev) handleEvent(ev.event, ev.data);
            }
          } catch {
            // Read interrupted: handled below (abort or dropped connection).
          }

          if (controller.signal.aborted || stopRequestedRef.current) {
            flushDelta();
            markStopped();
            return;
          }
          if (restart) {
            setPhaseSafe('waiting');
            await delay(250);
            continue;
          }
          if (requeue) {
            setPhaseSafe('waiting');
            ticket = ticketRef.current;
            await delay(350);
            continue;
          }
          if (finished || errored) return;

          // Stream closed without a terminal event.
          flushDelta();
          const current = messagesRef.current.find((m) => m.id === assistantId);
          if (current && current.content.trim()) {
            markStopped('The connection closed before the answer finished. Press regenerate to get a full reply.');
          } else {
            markError('The connection closed before AXIOM answered. Please try again.', 'network');
          }
          return;
        }
      } finally {
        flushDelta();
        if (abortRef.current === controller) abortRef.current = null;
        ticketRef.current = null;
        setPhaseSafe('idle');
      }
    },
    [applyMessages, setPhaseSafe, updateAssistant],
  );

  const startExchange = useCallback(
    async (prior: StoredMessage[], userText: string) => {
      const fullHistory: HistoryMessage[] = [
        ...prior
          .filter((m) => m.content.trim().length > 0 && !m.error)
          .map((m): HistoryMessage => ({ role: m.role, content: m.content })),
        { role: 'user', content: userText },
      ];
      const history = fullHistory.slice(-21);
      const userMsg: StoredMessage = { id: uid(), role: 'user', content: userText, createdAt: Date.now() };
      const assistantMsg: StoredMessage = { id: uid(), role: 'assistant', content: '', createdAt: Date.now() };
      forceScrollRef.current = true;
      applyMessages([...prior, userMsg, assistantMsg]);
      setBanner(null);
      setEditingId(null);
      setEditText('');
      setPhaseSafe('waiting');
      await runChat(history, assistantMsg.id);
      persistCurrent();
    },
    [applyMessages, persistCurrent, runChat, setPhaseSafe],
  );

  const sendMessage = useCallback(
    async (textOverride?: string) => {
      if (busy) return;
      const text = (textOverride ?? input).trim();
      if (!text) return;
      if (text.length > 8000) {
        setBanner({ kind: 'error', text: 'Your message is too long. Keep it under 8000 characters.' });
        return;
      }
      setInput('');
      const el = textareaRef.current;
      if (el) el.style.height = 'auto';
      await startExchange(messagesRef.current, text);
    },
    [busy, input, startExchange],
  );

  const stopGeneration = useCallback(() => {
    stopRequestedRef.current = true;
    const ticket = ticketRef.current;
    if (ticket) {
      void fetch('/api/chat/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
        keepalive: true,
      }).catch(() => undefined);
    }
    abortRef.current?.abort();
  }, []);

  const regenerate = useCallback(async () => {
    if (busy) return;
    const cur = messagesRef.current;
    let lastUserIdx = -1;
    for (let i = cur.length - 1; i >= 0; i--) {
      if (cur[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;
    const prior = cur.slice(0, lastUserIdx).filter((m) => m.content.trim().length > 0 && !m.error);
    const lastUser = cur[lastUserIdx];
    const fullHistory: HistoryMessage[] = [
      ...prior.map((m): HistoryMessage => ({ role: m.role, content: m.content })),
      { role: 'user', content: lastUser.content },
    ];
    const history = fullHistory.slice(-21);
    const assistantMsg: StoredMessage = { id: uid(), role: 'assistant', content: '', createdAt: Date.now() };
    forceScrollRef.current = true;
    applyMessages([...prior, lastUser, assistantMsg]);
    setBanner(null);
    setPhaseSafe('waiting');
    await runChat(history, assistantMsg.id);
    persistCurrent();
  }, [applyMessages, busy, persistCurrent, runChat, setPhaseSafe]);

  const submitEdit = useCallback(async () => {
    const text = editText.trim();
    if (!text || busy) return;
    if (text.length > 8000) {
      setBanner({ kind: 'error', text: 'Your message is too long. Keep it under 8000 characters.' });
      return;
    }
    const id = editingId;
    if (!id) return;
    const idx = messagesRef.current.findIndex((m) => m.id === id);
    if (idx === -1) return;
    const prior = messagesRef.current.slice(0, idx).filter((m) => m.content.trim().length > 0 && !m.error);
    await startExchange(prior, text);
  }, [busy, editText, editingId, startExchange]);

  const copyMessage = useCallback(async (m: StoredMessage) => {
    const ok = await copyToClipboard(m.content);
    if (ok) {
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((cur) => (cur === m.id ? null : cur)), 1600);
    }
  }, []);

  const clearEverything = useCallback(async () => {
    if (phaseRef.current !== 'idle') stopGeneration();
    applyMessages([]);
    setBanner(null);
    setEditingId(null);
    setConfirmClear(false);
    setSaveWarning(false);
    await clearLocalData();
    setWebMode('auto');
    webModeRef.current = 'auto';
  }, [applyMessages, stopGeneration]);

  const cycleWebMode = useCallback(() => {
    if (runtime && (!runtime.browsing.enabled || !runtime.browsing.available)) return;
    const next = WEB_CYCLE[webModeRef.current];
    webModeRef.current = next;
    setWebMode(next);
    savePrefs({ webMode: next });
  }, [runtime]);

  const exportChat = useCallback(() => {
    downloadMarkdown(trimConversation(messagesRef.current));
  }, []);

  const onComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const serviceBlocked = runtime && (runtime.maintenanceMode || !runtime.publicAccess || runtime.serviceAvailable === false);
  const browsingReady = !runtime || (runtime.browsing.enabled && runtime.browsing.available);
  const lastAssistantId = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  })();

  return (
    <div className="app-shell">
      <header className="shrink-0 border-b border-ink-800/80">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between gap-2 px-3 sm:px-5">
          <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label="AXIOM home">
            <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-ink-700 bg-ink-800 text-[13px] font-semibold tracking-tight text-mist-50">
              A
            </span>
            <span className="truncate text-[13px] font-semibold tracking-[0.2em] text-mist-100">AXIOM</span>
          </Link>
          <div className="flex items-center gap-0.5 sm:gap-1">
            <button
              type="button"
              onClick={cycleWebMode}
              disabled={!browsingReady}
              title={!browsingReady ? 'Web search is unavailable right now.' : WEB_DESCRIPTION[webMode]}
              aria-label={WEB_DESCRIPTION[webMode]}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                webMode === 'off'
                  ? 'border-ink-800 text-mist-500'
                  : webMode === 'on'
                    ? 'border-sand-500/50 bg-sand-500/10 text-sand-200'
                    : 'border-ink-700 text-mist-300 hover:text-mist-100'
              }`}
            >
              <GlobeIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Web</span>
              <span className="font-medium">{webMode === 'auto' ? 'Auto' : webMode === 'on' ? 'On' : 'Off'}</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={exportChat}
              disabled={messages.length === 0}
              title="Export conversation as Markdown"
              aria-label="Export conversation as Markdown"
            >
              <DownloadIcon className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setConfirmClear(true)}
              disabled={messages.length === 0 && !busy}
              title="Clear conversation and local data"
              aria-label="Clear conversation and local data"
            >
              <TrashIcon className="h-[18px] w-[18px]" />
            </button>
            <Link
              href="/privacy"
              className="ml-1 hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] text-mist-400 transition-colors hover:text-mist-100 sm:inline-flex"
            >
              <ShieldIcon className="h-4 w-4" />
              Privacy
            </Link>
            <Link href="/privacy" className="icon-btn sm:hidden" aria-label="Privacy" title="Privacy">
              <ShieldIcon className="h-[18px] w-[18px]" />
            </Link>
          </div>
        </div>
      </header>

      <main ref={scrollRef} className="chat-scroll flex-1">
        <div className="mx-auto w-full max-w-3xl px-4 pb-10 pt-6 sm:px-5 sm:pt-8">
          {!hydrated ? (
            <div className="flex h-[50vh] items-center justify-center text-sm text-mist-500">Loading…</div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-2 pb-6 pt-[9vh] text-center sm:pt-[14vh]">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink-700 bg-ink-850 text-lg font-semibold text-sand-300">
                A
              </div>
              <h1 className="mt-5 text-2xl font-semibold tracking-[0.16em] text-mist-50 sm:text-[26px]">AXIOM</h1>
              <p className="mt-2 text-[15px] text-mist-300 text-balance">Think clearly. Know better.</p>
              <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-mist-500 text-balance">
                Brutally honest answers. No sugar-coating. Current info from the web when you need it.
              </p>
              <div className="mt-8 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void sendMessage(s)}
                    disabled={busy || Boolean(serviceBlocked)}
                    className="rounded-xl border border-ink-800 bg-ink-900/70 px-4 py-3 text-left text-[13.5px] leading-snug text-mist-300 transition-colors hover:border-ink-700 hover:bg-ink-850 hover:text-mist-100 disabled:opacity-50"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-7">
              {messages.map((m) => {
                const isLastAssistant = m.id === lastAssistantId;
                const isPending =
                  m.role === 'assistant' && !m.content.trim() && !m.error && !m.stopped && busy;
                if (m.role === 'user') {
                  const isEditing = editingId === m.id;
                  return (
                    <div key={m.id} className="msg-in flex flex-col items-end gap-1.5">
                      {isEditing ? (
                        <div className="w-full rounded-2xl border border-ink-700 bg-ink-900 p-3">
                          <textarea
                            className="field"
                            rows={Math.min(10, Math.max(2, editText.split('\n').length + 1))}
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                void submitEdit();
                              } else if (e.key === 'Escape') {
                                setEditingId(null);
                                setEditText('');
                              }
                            }}
                            autoFocus
                            aria-label="Edit your message"
                          />
                          <div className="mt-2 flex justify-end gap-2">
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => {
                                setEditingId(null);
                                setEditText('');
                              }}
                            >
                              Cancel
                            </button>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitEdit()} disabled={!editText.trim() || busy}>
                              Save &amp; send
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2.5 text-[15px] leading-relaxed text-mist-100 sm:max-w-[80%]">
                            {m.content}
                          </div>
                          <div className="flex items-center gap-0.5 pr-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                            <button
                              type="button"
                              className="icon-btn h-7 w-7"
                              title="Copy message"
                              aria-label="Copy message"
                              onClick={() => void copyMessage(m)}
                            >
                              {copiedId === m.id ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              className="icon-btn h-7 w-7"
                              title="Edit and resend"
                              aria-label="Edit and resend message"
                              disabled={busy}
                              onClick={() => {
                                setEditingId(m.id);
                                setEditText(m.content);
                              }}
                            >
                              <PencilIcon className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                }

                return (
                  <div key={m.id} className="msg-in group">
                    <div className="mb-1.5 flex items-center gap-2">
                      <span className="text-[11px] font-semibold tracking-[0.18em] text-mist-500">AXIOM</span>
                    </div>

                    {isPending ? (
                      <div className="flex min-h-[28px] items-center gap-1.5 py-1 text-[14px] text-mist-400" role="status" aria-live="polite">
                        <span>{phase === 'waiting' ? 'Waiting for a response…' : phase === 'thinking' ? 'Thinking…' : 'Writing…'}</span>
                        <StatusDots />
                      </div>
                    ) : m.error ? (
                      <div className="rounded-xl border border-danger-400/30 bg-danger-900/50 px-4 py-3">
                        <p className="text-[14px] leading-relaxed text-danger-300">{m.errorMessage ?? 'Something went wrong. Please try again.'}</p>
                        {isLastAssistant && !busy && (
                          <button type="button" className="btn btn-sm mt-2.5" onClick={() => void regenerate()}>
                            <RefreshIcon className="h-3.5 w-3.5" />
                            Try again
                          </button>
                        )}
                      </div>
                    ) : (
                      <>
                        {m.sources && m.sources.length > 0 && (
                          <div className="mb-3.5">
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-medium uppercase tracking-[0.12em] text-mist-500">
                              <GlobeIcon className="h-3.5 w-3.5" />
                              Sources
                            </div>
                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                              {m.sources.map((s) => (
                                <a
                                  key={`${m.id}-${s.index}-${s.url}`}
                                  href={s.url}
                                  target="_blank"
                                  rel="noopener noreferrer nofollow"
                                  className="group/src flex min-w-0 items-start gap-2.5 rounded-xl border border-ink-800 bg-ink-900/70 px-3 py-2.5 transition-colors hover:border-ink-700 hover:bg-ink-850"
                                >
                                  <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-md bg-ink-800 text-[11px] font-medium text-sand-300">
                                    {s.index}
                                  </span>
                                  <span className="min-w-0">
                                    <span className="line-clamp-2 block text-[13px] leading-snug text-mist-200 group-hover/src:text-mist-50">
                                      {s.title}
                                    </span>
                                    <span className="mt-1 block truncate text-[11.5px] text-mist-500">
                                      {s.domain}
                                      {s.publishedDate ? ` · ${s.publishedDate}` : ''}
                                    </span>
                                  </span>
                                </a>
                              ))}
                            </div>
                          </div>
                        )}

                        {m.content.trim() ? (
                          <div>
                            <Markdown content={m.content} />
                            {busy && isLastAssistant && phase === 'streaming' && <span className="stream-caret" aria-hidden="true" />}
                          </div>
                        ) : null}

                        {m.stopped && (
                          <p className="mt-2 text-[12.5px] italic text-mist-500">
                            {m.errorMessage ?? 'Response stopped.'}
                          </p>
                        )}
                        {m.stopped && m.content.trim() && isLastAssistant && !busy && (
                          <div className="mt-2">
                            <button type="button" className="btn btn-sm" onClick={() => void regenerate()}>
                              <RefreshIcon className="h-3.5 w-3.5" />
                              Regenerate
                            </button>
                          </div>
                        )}

                        {!m.stopped && m.content.trim() && (
                          <div className="mt-2.5 flex items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <button
                              type="button"
                              className="icon-btn h-7 w-7"
                              title="Copy answer"
                              aria-label="Copy answer"
                              onClick={() => void copyMessage(m)}
                            >
                              {copiedId === m.id ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                            </button>
                            {isLastAssistant && !busy && (
                              <button
                                type="button"
                                className="icon-btn h-7 w-7"
                                title="Regenerate answer"
                                aria-label="Regenerate answer"
                                onClick={() => void regenerate()}
                              >
                                <RefreshIcon className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="h-2" />
        </div>
      </main>

      <footer className="shrink-0 bg-gradient-to-t from-ink-950 via-ink-950 to-transparent">
        <div className="mx-auto w-full max-w-3xl px-3 pb-[max(0.7rem,env(safe-area-inset-bottom))] pt-1 sm:px-5">
          {saveWarning && (
            <p className="mb-2 text-center text-[12px] text-sand-300">
              This browser could not save the chat locally. The conversation will be lost on refresh.
            </p>
          )}
          {banner && (
            <div
              className={`mx-auto mb-2 flex max-w-2xl items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed ${
                banner.kind === 'error'
                  ? 'border-danger-400/30 bg-danger-900/60 text-danger-300'
                  : 'border-ink-700 bg-ink-850 text-mist-300'
              }`}
              role="alert"
            >
              <span>{banner.text}</span>
              <button type="button" className="icon-btn h-6 w-6 flex-none" onClick={() => setBanner(null)} aria-label="Dismiss message">
                <XIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {serviceBlocked ? (
            <div className="rounded-2xl border border-ink-700 bg-ink-850 px-4 py-3.5 text-center text-[13.5px] text-mist-300">
              {runtime?.maintenanceMode
                ? 'AXIOM is taking a short break. Please check back soon.'
                : runtime?.publicAccess === false
                  ? 'AXIOM is not open to the public right now.'
                  : 'AXIOM is unavailable right now. Please try again shortly.'}
            </div>
          ) : (
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
            >
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  autoGrow();
                }}
                onKeyDown={onComposerKeyDown}
                rows={1}
                placeholder="Ask AXIOM anything…"
                aria-label="Message AXIOM"
                enterKeyHint="send"
                autoComplete="off"
                spellCheck
              />
              {busy ? (
                <button type="button" className="stop-btn" onClick={stopGeneration} title="Stop generating" aria-label="Stop generating">
                  <StopIcon className="h-4 w-4" />
                </button>
              ) : (
                <button type="submit" className="send-btn" disabled={!input.trim()} title="Send message" aria-label="Send message">
                  <ArrowUpIcon className="h-[18px] w-[18px]" />
                </button>
              )}
            </form>
          )}

          <p className="mt-2 px-1 text-center text-[11px] leading-relaxed text-mist-500">
            AXIOM can make mistakes. Check important facts. Chats stay in your browser.{' '}
            <Link href="/privacy" className="underline decoration-ink-600 underline-offset-2 hover:text-mist-300">
              Privacy
            </Link>
            {' · '}
            <Link href="/admin" className="underline decoration-ink-600 underline-offset-2 hover:text-mist-300">
              Admin
            </Link>
            <span className="hidden sm:inline"> · Enter to send, Shift+Enter for a new line</span>
          </p>
        </div>
      </footer>

      {confirmClear && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-title"
          onClick={() => setConfirmClear(false)}
        >
          <div className="card w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
            <h2 id="clear-title" className="text-[15px] font-semibold text-mist-50">
              Clear this conversation?
            </h2>
            <p className="mt-2 text-[13.5px] leading-relaxed text-mist-400">
              This deletes the conversation and preferences saved in this browser, and stops any answer in progress. It
              cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="btn btn-sm" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void clearEverything()}>
                Clear everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
