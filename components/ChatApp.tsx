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

function Chevron() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="chevron h-4 w-4">
      <path d="M5.5 7.5 10 12l4.5-4.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SourcesPanel({ sources }: { sources: PublicSource[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="collapse mb-3">
      <button type="button" className="collapse-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <GlobeIcon className="h-4 w-4" />
        <span>Sources</span>
        <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[11px] font-medium text-mist-300">{sources.length}</span>
        <Chevron />
      </button>
      <div className="collapse-body" data-open={open}>
        <div className="collapse-inner">
          <div className="grid grid-cols-1 gap-1.5 p-2.5 pt-0.5 sm:grid-cols-2">
            {sources.map((src) => (
              <a
                key={`${src.index}-${src.url}`}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="group/src flex min-w-0 items-start gap-2.5 rounded-xl border border-ink-800 bg-ink-850 px-3 py-2.5 transition-colors hover:border-sand-500/40 hover:bg-ink-800"
              >
                <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-md bg-ink-800 text-[11px] font-medium text-sand-300">
                  {src.index}
                </span>
                <span className="min-w-0">
                  <span className="line-clamp-2 block text-[13px] leading-snug text-mist-200 group-hover/src:text-mist-50">
                    {src.title}
                  </span>
                  <span className="mt-1 block truncate text-[11.5px] text-mist-500">
                    {src.domain}
                    {src.publishedDate ? ` · ${src.publishedDate}` : ''}
                  </span>
                </span>
              </a>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ThinkingBox({
  live,
  phase,
  sources,
  thinkingMs,
}: {
  live: boolean;
  phase: Phase;
  sources: PublicSource[];
  thinkingMs?: number;
}) {
  const [open, setOpen] = useState(live);
  useEffect(() => {
    if (!live) setOpen(false);
  }, [live]);

  const seconds = thinkingMs !== undefined ? Math.max(1, Math.round(thinkingMs / 1000)) : null;
  const label = live
    ? phase === 'waiting'
      ? 'Waiting in queue'
      : phase === 'streaming'
        ? 'Writing the answer'
        : 'Thinking'
    : `Thought for ${seconds ?? 1}s`;

  const steps: string[] = [];
  if (live && phase === 'waiting') steps.push('Waiting for a free slot in the queue');
  if (sources.length > 0) steps.push(`Searched the web and read ${sources.length} source${sources.length === 1 ? '' : 's'}`);
  if (live && phase === 'thinking') steps.push('Working through the question');
  if (live && phase === 'streaming') steps.push('Writing the answer');
  if (steps.length === 0) steps.push(live ? 'Working on your question' : 'Worked through the question');

  return (
    <div className="thinking-box" data-live={live}>
      <button type="button" className="thinking-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="thinking-glyph" aria-hidden="true" />
        <span
          className={live ? 'shimmer-text' : 'text-mist-200'}
          role={live ? 'status' : undefined}
          aria-live={live ? 'polite' : undefined}
        >
          {label}
        </span>
        <Chevron />
      </button>
      <div className="collapse-body" data-open={open}>
        <div className="collapse-inner">
          <div className="thinking-steps">
            {steps.map((step) => (
              <div key={step} className="thinking-step">
                <span className="thinking-step-dot" aria-hidden="true" />
                <span>{step}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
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
  const [menuOpen, setMenuOpen] = useState(false);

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
      if (stored.length > 0) {
        applyMessages(stored);
        forceScrollRef.current = true;
      }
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

  // On load, jump straight to the newest message.
  useEffect(() => {
    if (!hydrated) return;
    const el = scrollRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      forceScrollRef.current = false;
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [hydrated]);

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
      let tickId: ReturnType<typeof setInterval> | null = null;
      let drainWaiters: Array<() => void> = [];

      const appendChunk = (chunk: string) => {
        const cur = messagesRef.current;
        const idx = cur.findIndex((m) => m.id === assistantId);
        if (idx === -1) return;
        const next = cur.slice();
        const msg = next[idx];
        const patch: Partial<StoredMessage> = { content: msg.content + chunk, error: false };
        if (msg.content.length === 0 && patch.content && msg.thinkingMs === undefined) {
          patch.thinkingMs = Math.max(0, Date.now() - msg.createdAt);
        }
        next[idx] = { ...msg, ...patch };
        applyMessages(next);
      };

      const stopTyping = () => {
        if (tickId !== null) {
          clearInterval(tickId);
          tickId = null;
        }
      };

      const resolveDrain = () => {
        const waiters = drainWaiters;
        drainWaiters = [];
        for (const resolve of waiters) resolve();
      };

      const tick = () => {
        if (!pendingDelta) {
          stopTyping();
          resolveDrain();
          return;
        }
        if (stopRequestedRef.current) {
          const rest = pendingDelta;
          pendingDelta = '';
          stopTyping();
          appendChunk(rest);
          resolveDrain();
          return;
        }
        const backlog = pendingDelta.length;
        const n = Math.max(2, Math.ceil(backlog / 55));
        appendChunk(pendingDelta.slice(0, n));
        pendingDelta = pendingDelta.slice(n);
      };

      const scheduleTyping = () => {
        if (tickId === null) tickId = setInterval(tick, 16);
      };

      const flushDelta = () => {
        stopTyping();
        if (!pendingDelta) return;
        const chunk = pendingDelta;
        pendingDelta = '';
        appendChunk(chunk);
      };

      const finishTyping = () => {
        if (!pendingDelta) {
          flushDelta();
          return Promise.resolve();
        }
        scheduleTyping();
        return new Promise<void>((resolve) => drainWaiters.push(resolve));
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
                scheduleTyping();
              }
            } else if (event === 'requeue') {
              const d = data as { ticket?: string } | null;
              if (d && typeof d.ticket === 'string') {
                ticket = d.ticket;
                ticketRef.current = d.ticket;
              }
              requeue = true;
            } else if (event === 'done') {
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
          if (finished) {
            await finishTyping();
            return;
          }
          if (errored) return;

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
      <header className="shrink-0 border-b border-ink-800/70">
        <div className="mx-auto flex h-13 w-full max-w-3xl items-center justify-between gap-2 px-3 sm:h-14 sm:px-5">
          <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label="AXIOM home">
            <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-sand-300 text-[13px] font-bold text-[#17150f]">
              A
            </span>
            <span className="truncate text-[13px] font-semibold tracking-[0.22em] text-mist-50">AXIOM</span>
          </Link>
          <div className="flex items-center gap-0.5 sm:gap-1">
            <button
              type="button"
              onClick={cycleWebMode}
              disabled={!browsingReady}
              data-web={webMode}
              title={!browsingReady ? 'Web search is unavailable right now.' : WEB_DESCRIPTION[webMode]}
              aria-label={WEB_DESCRIPTION[webMode]}
              className="top-btn"
            >
              <GlobeIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Web</span>
              <span className="font-medium">{webMode === 'auto' ? 'Auto' : webMode === 'on' ? 'On' : 'Off'}</span>
            </button>
            <button
              type="button"
              className="icon-btn hidden sm:inline-flex"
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
              className="ml-1 hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] text-mist-300 transition-colors hover:text-mist-50 sm:inline-flex"
            >
              <ShieldIcon className="h-4 w-4" />
              Privacy
            </Link>
            <button
              type="button"
              className="icon-btn sm:hidden"
              aria-label="More options"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-[18px] w-[18px]">
                <circle cx="10" cy="4.5" r="1.5" />
                <circle cx="10" cy="10" r="1.5" />
                <circle cx="10" cy="15.5" r="1.5" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div className="fixed inset-0 z-40 sm:hidden" onClick={() => setMenuOpen(false)}>
          <div
            className="sheet-in card absolute right-3 top-14 w-52 overflow-hidden p-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="menu-item"
              disabled={messages.length === 0}
              onClick={() => {
                setMenuOpen(false);
                exportChat();
              }}
            >
              <DownloadIcon className="h-[18px] w-[18px]" />
              Export chat
            </button>
            <Link href="/privacy" className="menu-item" onClick={() => setMenuOpen(false)}>
              <ShieldIcon className="h-[18px] w-[18px]" />
              Privacy
            </Link>
            <Link href="/admin" className="menu-item" onClick={() => setMenuOpen(false)}>
              <ShieldIcon className="h-[18px] w-[18px]" />
              Admin
            </Link>
          </div>
        </div>
      )}

      <main ref={scrollRef} className="chat-scroll flex flex-1 flex-col">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pb-4 pt-4 sm:px-5 sm:pb-8 sm:pt-8">
          {!hydrated ? (
            <div className="flex flex-1 items-center justify-center py-16 text-sm text-mist-500">Loading…</div>
          ) : messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-1 py-8 text-center">
              <div className="pop-in flex h-14 w-14 items-center justify-center rounded-2xl bg-sand-300 text-xl font-bold text-[#17150f] shadow-[0_10px_30px_rgba(238,202,139,0.14)]">
                A
              </div>
              <h1 className="mt-4 text-xl font-semibold tracking-[0.24em] text-mist-50">AXIOM</h1>
              <div className="mt-8 grid w-full max-w-xl grid-cols-1 gap-2 sm:mt-10 sm:grid-cols-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void sendMessage(s)}
                    disabled={busy || Boolean(serviceBlocked)}
                    className="min-h-[52px] rounded-2xl border border-ink-800 bg-ink-900 px-4 py-3 text-left text-[14px] leading-snug text-mist-200 transition-all duration-150 hover:-translate-y-0.5 hover:border-sand-500/40 hover:bg-ink-850 hover:text-mist-50 active:translate-y-0 disabled:opacity-50 sm:min-h-0 sm:text-[13.5px]"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mt-auto space-y-6 pb-2 sm:space-y-7">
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
                          <div className="max-w-[92%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg bg-ink-750 px-4 py-2.5 text-[15px] leading-relaxed text-mist-50 sm:max-w-[80%]">
                            {m.content}
                          </div>
                          <div className="flex items-center gap-0.5 pr-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                            <button
                              type="button"
                              className="icon-btn h-9 w-9 sm:h-7 sm:w-7"
                              title="Copy message"
                              aria-label="Copy message"
                              onClick={() => void copyMessage(m)}
                            >
                              {copiedId === m.id ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              className="icon-btn h-9 w-9 sm:h-7 sm:w-7"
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

                    {isPending && (
                      <ThinkingBox live phase={phase} sources={m.sources ?? []} thinkingMs={m.thinkingMs} />
                    )}

                    {!isPending && m.error ? (
                      <div className="rounded-xl border border-danger-400/30 bg-danger-900/50 px-4 py-3">
                        <p className="text-[14px] leading-relaxed text-danger-300">{m.errorMessage ?? 'Something went wrong. Please try again.'}</p>
                        {isLastAssistant && !busy && (
                          <button type="button" className="btn btn-sm mt-2.5" onClick={() => void regenerate()}>
                            <RefreshIcon className="h-3.5 w-3.5" />
                            Try again
                          </button>
                        )}
                      </div>
                    ) : !isPending ? (
                      <>
                        {(m.thinkingMs !== undefined || (m.sources && m.sources.length > 0)) && (
                          <ThinkingBox live={false} phase={phase} sources={m.sources ?? []} thinkingMs={m.thinkingMs} />
                        )}

                        {m.sources && m.sources.length > 0 && <SourcesPanel sources={m.sources} />}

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
                              className="icon-btn h-9 w-9 sm:h-7 sm:w-7"
                              title="Copy answer"
                              aria-label="Copy answer"
                              onClick={() => void copyMessage(m)}
                            >
                              {copiedId === m.id ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                            </button>
                            {isLastAssistant && !busy && (
                              <button
                                type="button"
                                className="icon-btn h-9 w-9 sm:h-7 sm:w-7"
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
                    ) : null}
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

          <p className="mt-1.5 px-1 text-center text-[11.5px] leading-relaxed text-mist-500 sm:mt-2 sm:text-[11px]">
            AXIOM can make mistakes. Chats stay in your browser.{' '}
            <Link
              href="/privacy"
              className="inline-block px-1 py-1.5 align-middle text-mist-400 underline decoration-ink-600 underline-offset-2 hover:text-mist-200 sm:py-0"
            >
              Privacy
            </Link>
            {' · '}
            <Link
              href="/admin"
              className="inline-block px-1 py-1.5 align-middle text-mist-400 underline decoration-ink-600 underline-offset-2 hover:text-mist-200 sm:py-0"
            >
              Admin
            </Link>
            <span className="hidden sm:inline"> · Enter to send, Shift+Enter for a new line</span>
          </p>
        </div>
      </footer>

      {confirmClear && (
        <div
          className="backdrop-in fixed inset-0 z-50 flex items-end justify-center bg-black/70 px-0 sm:items-center sm:px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-title"
          onClick={() => setConfirmClear(false)}
        >
          <div
            className="sheet-in card w-full max-w-sm rounded-b-none rounded-t-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-xl sm:pb-5"
            onClick={(e) => e.stopPropagation()}
          >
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
