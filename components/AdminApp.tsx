'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, LogOutIcon, RefreshIcon } from './Icons';

type ApiResult<T> = { ok: boolean; status: number; data: T | null; error: string | null };
type ApiFn = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>>;

type Tab = 'overview' | 'prompt' | 'keys' | 'models' | 'limits' | 'browsing' | 'system';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'prompt', label: 'System prompt' },
  { id: 'keys', label: 'API keys' },
  { id: 'models', label: 'Models' },
  { id: 'limits', label: 'Rate limits' },
  { id: 'browsing', label: 'Web browsing' },
  { id: 'system', label: 'System' },
];

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '—';
  }
}

function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms <= 0) return 'now';
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}m ${r}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-mist-100">{label}</div>
        {hint && <div className="hint mt-0.5">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className="switch"
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="relative">
        <input
          type="number"
          className="field"
          value={Number.isFinite(value) ? value : ''}
          min={min}
          max={max}
          step={step}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          style={suffix ? { paddingRight: 44 } : undefined}
        />
        {suffix && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-mist-500">{suffix}</span>
        )}
      </div>
      {hint && <span className="hint mt-1 block">{hint}</span>}
    </label>
  );
}

function Notice({ kind, children }: { kind: 'error' | 'ok' | 'info'; children: React.ReactNode }) {
  const cls =
    kind === 'error'
      ? 'border-danger-400/30 bg-danger-900/50 text-danger-300'
      : kind === 'ok'
        ? 'border-ok-400/25 bg-[#12201a] text-ok-400'
        : 'border-ink-700 bg-ink-850 text-mist-300';
  return <div className={`rounded-lg border px-3.5 py-2.5 text-[13px] leading-relaxed ${cls}`}>{children}</div>;
}

function Loading() {
  return <div className="py-10 text-center text-sm text-mist-500">Loading…</div>;
}

function SectionHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-[17px] font-semibold tracking-tight text-mist-50">{title}</h2>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-mist-400">{description}</p>
    </div>
  );
}

/* ============================== Login ============================== */

function LoginView({
  configured,
  storeAvailable,
  onSuccess,
}: {
  configured: boolean;
  storeAvailable: boolean;
  onSuccess: (csrf: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => null)) as { csrf?: string; error?: { message?: string } } | null;
      if (res.ok && data?.csrf) {
        setPassword('');
        onSuccess(data.csrf);
      } else {
        setError(data?.error?.message ?? 'Sign-in failed. Please try again.');
      }
    } catch {
      setError('Could not reach AXIOM. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-ink-700 bg-ink-800 text-sm font-semibold text-sand-300">
            A
          </span>
          <div>
            <div className="text-[13px] font-semibold tracking-[0.2em] text-mist-100">AXIOM</div>
            <div className="text-[11.5px] text-mist-500">Administration</div>
          </div>
        </div>
        <div className="card p-5">
          {!storeAvailable ? (
            <Notice kind="error">The data store is not configured. Set the Upstash Redis variables before signing in.</Notice>
          ) : !configured ? (
            <Notice kind="error">Admin authentication is not configured. Set ADMIN_PASSWORD_HASH and ADMIN_SESSION_SECRET.</Notice>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label className="label" htmlFor="admin-password">
                  Admin password
                </label>
                <input
                  id="admin-password"
                  type="password"
                  className="field"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  autoFocus
                  placeholder="64-character password"
                />
              </div>
              {error && <Notice kind="error">{error}</Notice>}
              <button type="submit" className="btn btn-primary w-full" disabled={!password || busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}
        </div>
        <div className="mt-4 text-center">
          <Link href="/" className="text-[12.5px] text-mist-500 hover:text-mist-300">
            ← Back to AXIOM
          </Link>
        </div>
      </div>
    </div>
  );
}

/* ============================== Overview ============================== */

type OverviewData = {
  generatedAt: number;
  stats: {
    requests: number;
    success: number;
    failed: number;
    cancelled: number;
    rateLimitEvents: number;
    tokensIn: number;
    tokensOut: number;
    searches: number;
    searchFailures: number;
    lastModel: string | null;
    perModel: Record<string, { ok: number; fail: number; rateLimited: number }>;
  };
  models: {
    id: string;
    enabled: boolean;
    contextWindow: number;
    maxOutput: number;
    isDefault: boolean;
    state: { cooldownUntil: number; lastErrorAt: number | null; lastErrorCode: string | null; lastOkAt: number | null } | null;
    counts: { ok: number; fail: number; rateLimited: number };
  }[];
  defaultModel: string;
  lastModel: string | null;
  rotationPointer: number;
  rotation: string;
  queue: {
    waiting: number;
    busy: boolean;
    lastDispatchAt: number | null;
    nextDispatchAt: number | null;
    intervalMs: number;
    maxQueueLength: number;
    waitTimeoutMs: number;
  };
  prompt: { version: number; updatedAt: number; source: string };
  browsing: { enabled: boolean; providerChoice: string; provider: string | null; available: boolean; configuredProviders: string[]; autoBrowse: boolean };
  system: { maintenanceMode: boolean; publicAccess: boolean; maxOutputTokens: number };
  limits: { rpm: number; rph: number; rpd: number };
  store: { mode: string; production: boolean; durable: boolean };
  groqConfigured: boolean;
};

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="card px-4 py-3.5">
      <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-mist-500">{label}</div>
      <div className="mt-1 text-[22px] font-semibold tabular-nums tracking-tight text-mist-50">{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-mist-500">{sub}</div>}
    </div>
  );
}

function OverviewSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const res = await api<OverviewData>('/api/admin/overview');
    if (res.ok && res.data) {
      setData(res.data);
      setError(null);
    } else if (res.status !== 401) {
      setError(res.error ?? 'Could not load the overview.');
    }
    setLoading(false);
  }, [api]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [load]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <Notice kind="error">{error}</Notice>;
  if (!data) return null;

  const s = data.stats;
  const now = Date.now();
  const queueNext = data.queue.nextDispatchAt !== null ? data.queue.nextDispatchAt - now : null;

  return (
    <div>
      <SectionHeader
        title="Overview"
        description="Aggregate operational metrics for the last deployment lifetime. Conversation content is never stored on the server and never appears here."
      />
      <div className="space-y-5">
        {error && <Notice kind="error">{error}</Notice>}
        {!data.store.durable && (
          <Notice kind="error">
            The durable data store is not active ({data.store.mode}). Production requires Upstash Redis; the global queue cannot work without it.
          </Notice>
        )}
        {!data.groqConfigured && <Notice kind="error">No Groq API key is set. Add one under API keys — chat will not work until then.</Notice>}
        {data.system.maintenanceMode && <Notice kind="info">Maintenance mode is on. Public chat requests are paused.</Notice>}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Requests" value={s.requests} sub="Queued chat requests" />
          <StatCard label="Successful" value={s.success} sub={`${s.cancelled} cancelled`} />
          <StatCard label="Failed" value={s.failed} sub={`${s.rateLimitEvents} rate-limit events`} />
          <StatCard label="Tokens" value={s.tokensIn + s.tokensOut} sub={`${s.tokensIn} in · ${s.tokensOut} out`} />
          <StatCard label="Web searches" value={s.searches} sub={`${s.searchFailures} failed`} />
          <StatCard label="Queue waiting" value={data.queue.waiting} sub={`Max ${data.queue.maxQueueLength}`} />
          <StatCard label="Dispatch interval" value={`${(data.queue.intervalMs / 1000).toFixed(1)}s`} sub="Global, between requests" />
          <StatCard label="Prompt version" value={`v${data.prompt.version}`} sub={fmtTime(data.prompt.updatedAt)} />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-mist-100">Queue status</h3>
              <span className={`badge ${data.queue.busy ? 'badge-warn' : 'badge-ok'}`}>
                {data.queue.busy ? 'Processing a request' : 'Idle'}
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
              <dt className="text-mist-500">Waiting</dt>
              <dd className="text-right tabular-nums text-mist-100">{data.queue.waiting}</dd>
              <dt className="text-mist-500">Last dispatch</dt>
              <dd className="text-right text-mist-100">{fmtTime(data.queue.lastDispatchAt)}</dd>
              <dt className="text-mist-500">Next dispatch allowed</dt>
              <dd className="text-right text-mist-100">{queueNext === null ? '—' : fmtDuration(queueNext)}</dd>
              <dt className="text-mist-500">Minimum interval</dt>
              <dd className="text-right tabular-nums text-mist-100">{(data.queue.intervalMs / 1000).toFixed(1)}s</dd>
              <dt className="text-mist-500">Global concurrency</dt>
              <dd className="text-right tabular-nums text-mist-100">1 request</dd>
            </dl>
            <p className="hint mt-3">
              All Groq inference passes through one global FIFO queue. The interval is enforced across every server instance
              with Redis.
            </p>
          </div>

          <div className="card p-5">
            <h3 className="mb-3 text-[14px] font-semibold text-mist-100">System status</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
              <dt className="text-mist-500">Data store</dt>
              <dd className="flex justify-end">
                <span className={`badge ${data.store.durable ? 'badge-ok' : 'badge-danger'}`}>
                  {data.store.mode === 'upstash' ? 'Upstash Redis' : data.store.mode === 'tcp' ? 'Redis (TCP)' : data.store.mode === 'memory' ? 'Memory (dev only)' : 'Not configured'}
                </span>
              </dd>
              <dt className="text-mist-500">Web browsing</dt>
              <dd className="flex justify-end">
                <span className={`badge ${data.browsing.available ? 'badge-ok' : 'badge-danger'}`}>
                  {data.browsing.available ? `Active · ${data.browsing.provider}` : data.browsing.enabled ? 'No search provider' : 'Disabled'}
                </span>
              </dd>
              <dt className="text-mist-500">Search providers</dt>
              <dd className="text-right text-mist-100">{data.browsing.configuredProviders.join(', ')}</dd>
              <dt className="text-mist-500">Public access</dt>
              <dd className="text-right text-mist-100">{data.system.publicAccess ? 'Enabled' : 'Disabled'}</dd>
              <dt className="text-mist-500">Maintenance mode</dt>
              <dd className="text-right text-mist-100">{data.system.maintenanceMode ? 'On' : 'Off'}</dd>
              <dt className="text-mist-500">Client limits</dt>
              <dd className="text-right tabular-nums text-mist-100">
                {data.limits.rpm}/min · {data.limits.rph}/hr · {data.limits.rpd}/day
              </dd>
            </dl>
            <p className="hint mt-3">Metrics are counters only. No messages, prompts or IP addresses are stored.</p>
          </div>
        </div>

        <div className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-ink-800 px-5 py-3.5">
            <h3 className="text-[14px] font-semibold text-mist-100">Model availability</h3>
            <button type="button" className="btn btn-sm" onClick={() => void load()}>
              <RefreshIcon className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-[13px]">
              <thead className="text-[11.5px] uppercase tracking-[0.08em] text-mist-500">
                <tr className="border-b border-ink-800">
                  <th className="px-5 py-2.5 font-medium">Model</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 text-right font-medium">Success</th>
                  <th className="px-3 py-2.5 text-right font-medium">Failed</th>
                  <th className="px-3 py-2.5 text-right font-medium">Rate limits</th>
                  <th className="px-3 py-2.5 font-medium">Cooldown</th>
                  <th className="px-5 py-2.5 font-medium">Last success</th>
                </tr>
              </thead>
              <tbody>
                {data.models.map((m) => {
                  const cooling = Boolean(m.state && m.state.cooldownUntil > now);
                  const status = !m.enabled ? 'disabled' : cooling ? 'cooldown' : m.state?.lastOkAt ? 'ready' : 'idle';
                  return (
                    <tr key={m.id} className="border-b border-ink-800/70 last:border-0">
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[12.5px] text-mist-100">{m.id}</span>
                          {m.isDefault && <span className="badge badge-warn">Default</span>}
                          {data.lastModel === m.id && <span className="badge">Last used</span>}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`badge ${status === 'ready' ? 'badge-ok' : status === 'cooldown' ? 'badge-warn' : status === 'disabled' ? '' : ''}`}>
                          {status === 'ready' ? 'Available' : status === 'cooldown' ? 'Cooling down' : status === 'disabled' ? 'Disabled' : 'No calls yet'}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-mist-200">{m.counts.ok}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-mist-200">{m.counts.fail}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-mist-200">{m.counts.rateLimited}</td>
                      <td className="px-3 py-3 text-mist-300">{cooling && m.state ? fmtDuration(m.state.cooldownUntil - now) : '—'}</td>
                      <td className="px-5 py-3 text-mist-400">{fmtTime(m.state?.lastOkAt ?? null)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <p className="hint">Updated {fmtTime(data.generatedAt)} · auto-refreshes every 15 seconds</p>
      </div>
    </div>
  );
}

/* ============================== Prompt ============================== */

type PromptVersion = {
  id: string;
  version: number;
  content: string;
  createdAt: number;
  source: string;
  note: string;
};

type PromptData = {
  current: PromptVersion;
  versions: PromptVersion[];
  defaultPrompt: string;
  safetyPrompt: string;
  limits: { min: number; max: number };
};

function PromptSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<PromptData | null>(null);
  const [content, setContent] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const apply = useCallback((d: PromptData, syncEditor: boolean) => {
    setData(d);
    if (syncEditor) setContent(d.current.content);
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api<PromptData>('/api/admin/prompt');
      if (res.ok && res.data) apply(res.data, true);
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load the prompt.' });
      setLoading(false);
    })();
  }, [api, apply]);

  const publish = async () => {
    if (!data || busy) return;
    setBusy('publish');
    setMessage(null);
    const res = await api<PromptData>('/api/admin/prompt', { method: 'PUT', body: { content, note: note.trim() || undefined } });
    if (res.ok && res.data) {
      apply(res.data, true);
      setNote('');
      setMessage({ kind: 'ok', text: `Published as version v${res.data.current.version}. New requests use it immediately.` });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not publish the prompt.' });
    }
    setBusy(null);
  };

  const restore = async (versionId: string) => {
    if (busy) return;
    setBusy(versionId);
    setMessage(null);
    const res = await api<PromptData>('/api/admin/prompt', { method: 'POST', body: { action: 'restore', versionId } });
    if (res.ok && res.data) {
      apply(res.data, true);
      setMessage({ kind: 'ok', text: `Restored as version v${res.data.current.version}.` });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not restore that version.' });
    }
    setBusy(null);
  };

  const reset = async () => {
    if (busy) return;
    if (!window.confirm('Reset the personality prompt to the built-in default? The current prompt stays in version history.')) return;
    setBusy('reset');
    setMessage(null);
    const res = await api<PromptData>('/api/admin/prompt', { method: 'POST', body: { action: 'reset' } });
    if (res.ok && res.data) {
      apply(res.data, true);
      setMessage({ kind: 'ok', text: `Reset to the default as version v${res.data.current.version}.` });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not reset the prompt.' });
    }
    setBusy(null);
  };

  if (loading) return <Loading />;
  if (!data) return <Notice kind="error">{message?.text ?? 'Could not load the prompt.'}</Notice>;

  const dirty = content !== data.current.content;
  const length = content.trim().length;
  const tooShort = length < data.limits.min;
  const tooLong = content.length > data.limits.max;

  return (
    <div>
      <SectionHeader
        title="System prompt"
        description="The primary personality prompt for AXIOM. Edit and publish it live, review version history, restore an earlier version or reset to the default. The fixed core safety rules are kept separate and cannot be edited here."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        <div className="card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge badge-ok">Live · v{data.current.version}</span>
              <span className="badge">{data.current.source}</span>
              <span className="text-[12px] text-mist-500">Published {fmtTime(data.current.createdAt)}</span>
            </div>
            <button type="button" className="btn btn-sm" onClick={reset} disabled={Boolean(busy)}>
              Reset to default
            </button>
          </div>
          <textarea
            className="field min-h-[340px] w-full"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck
            aria-label="Editable personality prompt"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className={`text-[12px] ${tooShort || tooLong ? 'text-danger-300' : 'text-mist-500'}`}>
              {content.length.toLocaleString()} / {data.limits.max.toLocaleString()} characters
              {tooShort ? ` · at least ${data.limits.min} required` : ''}
            </span>
            <span className="text-[12px] text-mist-500">{dirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
          </div>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              className="field sm:flex-1"
              placeholder="Optional note for this version (for example: shorter answers)"
              value={note}
              maxLength={120}
              onChange={(e) => setNote(e.target.value)}
            />
            <button type="button" className="btn btn-primary" onClick={() => void publish()} disabled={Boolean(busy) || tooShort || tooLong}>
              {busy === 'publish' ? 'Publishing…' : 'Save & publish'}
            </button>
          </div>
          <p className="hint mt-3">
            Safety rules and runtime context (current date, live web results) are added around this prompt automatically.
          </p>
        </div>

        <details className="card p-5">
          <summary className="cursor-pointer text-[13.5px] font-medium text-mist-100">Fixed core safety rules (read-only)</summary>
          <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950 p-3.5 font-mono text-[12px] leading-relaxed text-mist-300">
            {data.safetyPrompt}
          </pre>
        </details>

        <div className="card p-5">
          <h3 className="mb-3 text-[14px] font-semibold text-mist-100">Version history ({data.versions.length})</h3>
          <div className="space-y-2">
            {data.versions.map((v) => {
              const isCurrent = v.version === data.current.version;
              return (
                <div key={v.id} className={`rounded-xl border px-4 py-3 ${isCurrent ? 'border-sand-500/40 bg-sand-500/5' : 'border-ink-800 bg-ink-950/40'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-mist-100">v{v.version}</span>
                      {isCurrent && <span className="badge badge-ok">Live</span>}
                      <span className="badge">{v.source}</span>
                      <span className="text-[12px] text-mist-500">{fmtTime(v.createdAt)}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button type="button" className="btn btn-sm" onClick={() => setContent(v.content)} disabled={Boolean(busy)}>
                        Load into editor
                      </button>
                      {!isCurrent && (
                        <button type="button" className="btn btn-sm" onClick={() => void restore(v.id)} disabled={Boolean(busy)}>
                          {busy === v.id ? 'Restoring…' : 'Restore'}
                        </button>
                      )}
                    </div>
                  </div>
                  {v.note && <div className="mt-1 text-[12.5px] text-mist-400">{v.note}</div>}
                  <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[12px] leading-relaxed text-mist-500">{v.content}</p>
                </div>
              );
            })}
          </div>
          <p className="hint mt-3">The last 30 versions are kept in the durable store. Restoring creates a new version, so nothing is lost.</p>
        </div>
      </div>
    </div>
  );
}

/* ============================== API keys ============================== */

type SecretView = { configured: boolean; source: 'admin' | 'env' | 'none'; masked: string | null; envFallback: boolean };
type KeysData = { keys: Record<'groqApiKey' | 'tavilyApiKey' | 'braveApiKey' | 'serperApiKey', SecretView> };

const KEY_DEFS: { field: keyof KeysData['keys']; label: string; placeholder: string; hint: string }[] = [
  {
    field: 'groqApiKey',
    label: 'Groq API key',
    placeholder: 'gsk_…',
    hint: 'Required for chat. Create a key at console.groq.com/keys. New Groq keys are checked against Groq before they are saved.',
  },
  {
    field: 'tavilyApiKey',
    label: 'Tavily API key',
    placeholder: 'tvly-…',
    hint: 'Optional. Stronger web search with page content. Free tier at app.tavily.com.',
  },
  {
    field: 'braveApiKey',
    label: 'Brave Search API key',
    placeholder: 'BSA…',
    hint: 'Optional. Independent web search index. Free tier at brave.com/search/api.',
  },
  {
    field: 'serperApiKey',
    label: 'Serper API key',
    placeholder: 'Paste your key',
    hint: 'Optional. Google results through serper.dev.',
  },
];

function KeysSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<KeysData | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await api<KeysData>('/api/admin/keys');
      if (res.ok && res.data) setData(res.data);
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load API keys.' });
      setLoading(false);
    })();
  }, [api]);

  const save = async () => {
    if (!data || busy) return;
    const body: Record<string, string> = {};
    for (const def of KEY_DEFS) {
      const v = inputs[def.field]?.trim();
      if (v) body[def.field] = v;
    }
    if (Object.keys(body).length === 0) {
      setMessage({ kind: 'info', text: 'Type a new key into at least one field first.' });
      return;
    }
    setBusy('save');
    setMessage(null);
    const res = await api<KeysData>('/api/admin/keys', { method: 'PUT', body });
    if (res.ok && res.data) {
      setData(res.data);
      setInputs({});
      setMessage({ kind: 'ok', text: 'API keys saved. New requests use them right away.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not save the keys.' });
    }
    setBusy(null);
  };

  const removeKey = async (field: keyof KeysData['keys'], label: string) => {
    if (!data || busy) return;
    if (!window.confirm(`Remove the stored ${label}? If a matching environment variable exists, it becomes active again.`)) return;
    setBusy(field);
    setMessage(null);
    const res = await api<KeysData>('/api/admin/keys', { method: 'PUT', body: { [field]: null } });
    if (res.ok && res.data) {
      setData(res.data);
      setMessage({ kind: 'ok', text: `${label} removed from admin storage.` });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not remove the key.' });
    }
    setBusy(null);
  };

  const testGroq = async () => {
    if (busy) return;
    setBusy('test');
    setMessage(null);
    const res = await api<{ ok: true; modelCount: number }>('/api/admin/keys', {
      method: 'POST',
      body: { action: 'test_groq' },
    });
    if (res.ok && res.data) setMessage({ kind: 'ok', text: `Groq key works. ${res.data.modelCount} models are available to AXIOM.` });
    else setMessage({ kind: 'error', text: res.error ?? 'Groq key test failed.' });
    setBusy(null);
  };

  if (loading) return <Loading />;
  if (!data) return <Notice kind="error">{message?.text ?? 'Could not load API keys.'}</Notice>;

  const groq = data.keys.groqApiKey;

  return (
    <div>
      <SectionHeader
        title="API keys"
        description="Manage the service keys AXIOM uses. Values are stored on the server in Redis and are never sent back to any browser. Environment variables still work as a fallback; a key saved here takes priority."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        {!groq.configured && <Notice kind="error">No Groq API key is set. Chat will not work until you add one below.</Notice>}
        <div className="card p-5">
          <div className="space-y-5">
            {KEY_DEFS.map((def) => {
              const view = data.keys[def.field];
              const statusBadge =
                view.source === 'admin' ? (
                  <span className="badge badge-ok">Saved in admin</span>
                ) : view.source === 'env' ? (
                  <span className="badge badge-warn">From environment</span>
                ) : (
                  <span className="badge badge-danger">Not set</span>
                );
              return (
                <div key={def.field}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <label className="label" htmlFor={`key-${def.field}`} style={{ marginBottom: 0 }}>
                      {def.label}
                    </label>
                    <div className="flex items-center gap-2">
                      {statusBadge}
                      {view.masked && <span className="font-mono text-[12px] text-mist-500">{view.masked}</span>}
                      {view.source === 'admin' && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void removeKey(def.field, def.label)}
                          disabled={Boolean(busy)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    id={`key-${def.field}`}
                    type="password"
                    className="field w-full"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={view.configured ? 'Enter a new key to replace the current one' : def.placeholder}
                    value={inputs[def.field] ?? ''}
                    onChange={(e) => setInputs((cur) => ({ ...cur, [def.field]: e.target.value }))}
                  />
                  <p className="hint mt-1.5">{def.hint}</p>
                </div>
              );
            })}
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-ink-800 pt-4">
            <button type="button" className="btn btn-sm" onClick={() => void testGroq()} disabled={Boolean(busy) || !groq.configured}>
              {busy === 'test' ? 'Testing…' : 'Test Groq key'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={Boolean(busy)}>
              {busy === 'save' ? 'Saving…' : 'Save keys'}
            </button>
          </div>
        </div>
        <p className="hint">
          Leave a field empty to keep its current key. Web browsing works without a search key through the built-in keyless
          search (DuckDuckGo, Wikipedia, Google News); add Tavily, Brave or Serper for stronger results. The admin password hash, session secret and Redis
          credentials stay in deployment environment variables because they are needed before this panel can load.
        </p>
      </div>
    </div>
  );
}

/* ============================== Models ============================== */

type PoolEntry = { id: string; enabled: boolean; contextWindow: number; maxOutput: number };
type DiscoveredModel = { id: string; contextWindow: number; maxOutput: number; ownedBy: string | null; active: boolean };
type ModelsData = {
  pool: PoolEntry[];
  defaultModel: string;
  rotation: string;
  discovered: { models: DiscoveredModel[]; fetchedAt: number } | null;
  states: Record<string, { cooldownUntil: number; lastOkAt: number | null }>;
  rotationPointer: number;
  lastModel: string | null;
  groqConfigured: boolean;
};

function ModelsSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<ModelsData | null>(null);
  const [pool, setPool] = useState<PoolEntry[]>([]);
  const [defaultModel, setDefaultModel] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);

  const apply = useCallback((d: ModelsData) => {
    setData(d);
    setPool(d.pool.map((m) => ({ ...m })));
    setDefaultModel(d.defaultModel);
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api<ModelsData>('/api/admin/models');
      if (res.ok && res.data) apply(res.data);
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load models.' });
      setLoading(false);
    })();
  }, [api, apply]);

  const dirty = useMemo(() => {
    if (!data) return false;
    return defaultModel !== data.defaultModel || JSON.stringify(pool) !== JSON.stringify(data.pool);
  }, [data, pool, defaultModel]);

  const save = async () => {
    if (busy) return;
    setBusy('save');
    setMessage(null);
    const res = await api<ModelsData>('/api/admin/models', { method: 'PUT', body: { pool, defaultModel } });
    if (res.ok && res.data) {
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Model pool saved. Rotation uses the new settings immediately.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not save models.' });
    }
    setBusy(null);
  };

  const discover = async () => {
    if (busy) return;
    setBusy('discover');
    setMessage(null);
    const res = await api<ModelsData>('/api/admin/models', { method: 'POST', body: { action: 'discover' } });
    if (res.ok && res.data) {
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Model list refreshed from Groq. New models are added disabled until you enable them.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not refresh models from Groq.' });
    }
    setBusy(null);
  };

  if (loading) return <Loading />;
  if (!data) return <Notice kind="error">{message?.text ?? 'Could not load models.'}</Notice>;

  const now = Date.now();
  const enabledCount = pool.filter((m) => m.enabled).length;

  return (
    <div>
      <SectionHeader
        title="Model management"
        description="AXIOM rotates across the enabled Groq models in round-robin order. Disabled models are never called. Rate-limited or unavailable models cool down and are skipped automatically, with fallback to the next available model."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-mist-400">
              <span className="badge badge-warn">Rotation: round-robin</span>
              <span className="badge">Next pointer: #{data.rotationPointer}</span>
              {data.lastModel && <span className="badge badge-ok">Last used: {data.lastModel}</span>}
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void discover()} disabled={Boolean(busy)}>
              <RefreshIcon className={`h-3.5 w-3.5 ${busy === 'discover' ? 'spin' : ''}`} />
              {busy === 'discover' ? 'Checking Groq…' : 'Refresh from Groq'}
            </button>
          </div>
          <p className="hint mt-2">
            {data.discovered
              ? `Last checked against Groq: ${fmtTime(data.discovered.fetchedAt)}. Availability is re-checked, never assumed.`
              : 'Model availability has not been checked against Groq yet. Click “Refresh from Groq” to discover the models your key can use.'}
          </p>
        </div>

        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-[13px]">
              <thead className="text-[11.5px] uppercase tracking-[0.08em] text-mist-500">
                <tr className="border-b border-ink-800">
                  <th className="px-5 py-2.5 font-medium">Enabled</th>
                  <th className="px-3 py-2.5 font-medium">Model</th>
                  <th className="px-3 py-2.5 text-right font-medium">Context window</th>
                  <th className="px-3 py-2.5 text-right font-medium">Max output</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 text-center font-medium">Default</th>
                </tr>
              </thead>
              <tbody>
                {pool.map((m, idx) => {
                  const state = data.states[m.id];
                  const cooling = Boolean(state && state.cooldownUntil > now);
                  return (
                    <tr key={m.id} className="border-b border-ink-800/70 last:border-0">
                      <td className="px-5 py-3">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={m.enabled}
                          aria-label={`Enable ${m.id}`}
                          className="switch"
                          onClick={() => setPool((prev) => prev.map((p, i) => (i === idx ? { ...p, enabled: !p.enabled } : p)))}
                        >
                          <span />
                        </button>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[12.5px] text-mist-100">{m.id}</span>
                          {m.id === defaultModel && <span className="badge badge-warn">Default</span>}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-mist-300">{m.contextWindow.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-mist-300">{m.maxOutput.toLocaleString()}</td>
                      <td className="px-3 py-3">
                        <span className={`badge ${!m.enabled ? '' : cooling ? 'badge-warn' : 'badge-ok'}`}>
                          {!m.enabled ? 'Disabled' : cooling ? `Cooldown ${fmtDuration(state.cooldownUntil - now)}` : 'Enabled'}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-center">
                        <input
                          type="radio"
                          name="default-model"
                          className="h-4 w-4 accent-[#d8c59a]"
                          checked={defaultModel === m.id}
                          disabled={!m.enabled}
                          onChange={() => setDefaultModel(m.id)}
                          aria-label={`Make ${m.id} the default model`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-800 px-5 py-3.5">
            <span className="text-[12.5px] text-mist-500">
              {enabledCount} of {pool.length} models enabled. The default model is called first in each rotation cycle; if it is cooling down, the next available model answers.
            </span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={!dirty || Boolean(busy) || enabledCount === 0}>
              {busy === 'save' ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
        {!data.groqConfigured && <Notice kind="error">No Groq API key is set. Add one under API keys to refresh models and chat.</Notice>}
        <p className="hint">
          Retry, timeout and cooldown values are under <strong className="text-mist-300">Rate limits</strong>. A model that returns a
          rate-limit error is placed in cooldown and is not retried for that request.
        </p>
      </div>
    </div>
  );
}

/* ============================== Rate limits ============================== */

type LimitsData = {
  rpm: number;
  rph: number;
  rpd: number;
  queueIntervalMs: number;
  maxQueueLength: number;
  waitTimeoutMs: number;
  ticketTtlMs: number;
  lockLeaseMs: number;
  maxRetriesPerRequest: number;
  requestTimeoutMs: number;
  cooldownRateLimitMs: number;
  cooldownErrorMs: number;
};

type LimitsForm = {
  rpm: number;
  rph: number;
  rpd: number;
  intervalSec: number;
  maxQueueLength: number;
  waitSec: number;
  ticketSec: number;
  leaseSec: number;
  maxRetriesPerRequest: number;
  timeoutSec: number;
  cooldownRateSec: number;
  cooldownErrorSec: number;
};

function toForm(d: LimitsData): LimitsForm {
  return {
    rpm: d.rpm,
    rph: d.rph,
    rpd: d.rpd,
    intervalSec: d.queueIntervalMs / 1000,
    maxQueueLength: d.maxQueueLength,
    waitSec: d.waitTimeoutMs / 1000,
    ticketSec: d.ticketTtlMs / 1000,
    leaseSec: d.lockLeaseMs / 1000,
    maxRetriesPerRequest: d.maxRetriesPerRequest,
    timeoutSec: d.requestTimeoutMs / 1000,
    cooldownRateSec: d.cooldownRateLimitMs / 1000,
    cooldownErrorSec: d.cooldownErrorMs / 1000,
  };
}

function LimitsSection({ api }: { api: ApiFn }) {
  const [form, setForm] = useState<LimitsForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await api<LimitsData>('/api/admin/limits');
      if (res.ok && res.data) setForm(toForm(res.data));
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load limits.' });
      setLoading(false);
    })();
  }, [api]);

  const set = <K extends keyof LimitsForm>(key: K, value: LimitsForm[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  const save = async () => {
    if (!form || busy) return;
    setBusy(true);
    setMessage(null);
    const payload: LimitsData = {
      rpm: form.rpm,
      rph: form.rph,
      rpd: form.rpd,
      queueIntervalMs: Math.round(form.intervalSec * 1000),
      maxQueueLength: form.maxQueueLength,
      waitTimeoutMs: Math.round(form.waitSec * 1000),
      ticketTtlMs: Math.round(form.ticketSec * 1000),
      lockLeaseMs: Math.round(form.leaseSec * 1000),
      maxRetriesPerRequest: form.maxRetriesPerRequest,
      requestTimeoutMs: Math.round(form.timeoutSec * 1000),
      cooldownRateLimitMs: Math.round(form.cooldownRateSec * 1000),
      cooldownErrorMs: Math.round(form.cooldownErrorSec * 1000),
    };
    const res = await api<LimitsData>('/api/admin/limits', { method: 'PUT', body: payload });
    if (res.ok && res.data) {
      setForm(toForm(res.data));
      setMessage({ kind: 'ok', text: 'Limits saved. They apply to new requests immediately and persist across deployments.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not save limits.' });
    }
    setBusy(false);
  };

  if (loading) return <Loading />;
  if (!form) return <Notice kind="error">{message?.text ?? 'Could not load limits.'}</Notice>;

  const invalid = Object.values(form).some((v) => !Number.isFinite(v));

  return (
    <div>
      <SectionHeader
        title="Rate limits & queue"
        description="Client limits are counted per hashed IP address. The Groq queue is global: one request at a time with a minimum interval between dispatches, enforced through Redis across all server instances."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}

        <div className="card p-5">
          <h3 className="mb-4 text-[14px] font-semibold text-mist-100">Client request limits</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField label="Requests per minute" value={form.rpm} onChange={(v) => set('rpm', v)} min={1} max={600} />
            <NumberField label="Requests per hour" value={form.rph} onChange={(v) => set('rph', v)} min={1} max={20000} />
            <NumberField label="Requests per day" value={form.rpd} onChange={(v) => set('rpd', v)} min={1} max={200000} />
          </div>
        </div>

        <div className="card p-5">
          <h3 className="mb-4 text-[14px] font-semibold text-mist-100">Global Groq queue</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <NumberField
              label="Dispatch interval"
              value={form.intervalSec}
              onChange={(v) => set('intervalSec', v)}
              min={1}
              max={120}
              step={0.5}
              suffix="sec"
              hint="Minimum time between two Groq dispatches (default 5 seconds)."
            />
            <NumberField label="Max queue length" value={form.maxQueueLength} onChange={(v) => set('maxQueueLength', v)} min={1} max={1000} hint="Requests beyond this are told to try again shortly." />
            <NumberField label="Client reconnect window" value={form.waitSec} onChange={(v) => set('waitSec', v)} min={5} max={50} suffix="sec" hint="How long a request waits before the browser reconnects and keeps its place." />
            <NumberField label="Queue ticket lifetime" value={form.ticketSec} onChange={(v) => set('ticketSec', v)} min={30} max={600} suffix="sec" hint="Abandoned waiting tickets expire after this time." />
            <NumberField label="Processing lease" value={form.leaseSec} onChange={(v) => set('leaseSec', v)} min={15} max={120} suffix="sec" hint="A crashed request loses its lock after this time. Refreshed while streaming." />
            <div className="rounded-xl border border-ink-800 bg-ink-950/50 px-4 py-3">
              <div className="label">Concurrent Groq requests</div>
              <div className="text-[15px] font-semibold tabular-nums text-mist-100">1 (global)</div>
              <div className="hint mt-1">Fixed by the sequential queue design.</div>
            </div>
          </div>
        </div>

        <div className="card p-5">
          <h3 className="mb-4 text-[14px] font-semibold text-mist-100">Model fallbacks & cooldowns</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <NumberField label="Fallback models per request" value={form.maxRetriesPerRequest} onChange={(v) => set('maxRetriesPerRequest', v)} min={0} max={5} hint="Extra models tried after the first one fails." />
            <NumberField label="Request timeout" value={form.timeoutSec} onChange={(v) => set('timeoutSec', v)} min={5} max={120} suffix="sec" hint="Abort a stalled Groq call and fall back." />
            <NumberField label="Rate-limit cooldown" value={form.cooldownRateSec} onChange={(v) => set('cooldownRateSec', v)} min={5} max={3600} suffix="sec" hint="How long a rate-limited model is skipped (minimum)." />
            <NumberField label="Error cooldown" value={form.cooldownErrorSec} onChange={(v) => set('cooldownErrorSec', v)} min={5} max={3600} suffix="sec" hint="Cooldown after repeated transient errors or an unavailable model." />
          </div>
        </div>

        <div className="flex justify-end">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || invalid}>
            {busy ? 'Saving…' : 'Save limits'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================== Web browsing ============================== */

type BrowsingData = {
  enabled: boolean;
  provider: 'auto' | 'tavily' | 'brave' | 'serper' | 'duckduckgo';
  autoBrowse: boolean;
  maxResults: number;
  maxPages: number;
  maxCharsPerPage: number;
  fetchTimeoutMs: number;
  configuredProviders: string[];
  resolvedProvider: string | null;
};

function BrowsingSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<BrowsingData | null>(null);
  const [form, setForm] = useState<Omit<BrowsingData, 'configuredProviders' | 'resolvedProvider'> | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const apply = useCallback((d: BrowsingData) => {
    setData(d);
    setForm({
      enabled: d.enabled,
      provider: d.provider,
      autoBrowse: d.autoBrowse,
      maxResults: d.maxResults,
      maxPages: d.maxPages,
      maxCharsPerPage: d.maxCharsPerPage,
      fetchTimeoutMs: d.fetchTimeoutMs,
    });
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api<BrowsingData>('/api/admin/browsing');
      if (res.ok && res.data) apply(res.data);
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load browsing settings.' });
      setLoading(false);
    })();
  }, [api, apply]);

  const set = <K extends keyof NonNullable<typeof form>>(key: K, value: NonNullable<typeof form>[K]) =>
    setForm((f) => (f ? { ...f, [key]: value } : f));

  const save = async () => {
    if (!form || busy) return;
    setBusy(true);
    setMessage(null);
    const res = await api<BrowsingData>('/api/admin/browsing', {
      method: 'PUT',
      body: { ...form, fetchTimeoutMs: Math.round(form.fetchTimeoutMs) },
    });
    if (res.ok && res.data) {
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Browsing settings saved.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not save browsing settings.' });
    }
    setBusy(false);
  };

  if (loading) return <Loading />;
  if (!form || !data) return <Notice kind="error">{message?.text ?? 'Could not load browsing settings.'}</Notice>;

  const providerOptions: { value: BrowsingData['provider']; label: string }[] = [
    { value: 'auto', label: 'Auto (keyed provider first, then keyless search)' },
    { value: 'tavily', label: 'Tavily (needs key)' },
    { value: 'brave', label: 'Brave Search (needs key)' },
    { value: 'serper', label: 'Serper / Google (needs key)' },
    { value: 'duckduckgo', label: 'Keyless search: DuckDuckGo, Wikipedia, Google News (no key needed)' },
  ];

  return (
    <div>
      <SectionHeader
        title="Web browsing"
        description="Live research searches the web on the server, then fetches the top pages safely and converts them to readable text for the model. Browsing works out of the box with keyless search (DuckDuckGo, Wikipedia, Google News fallbacks); add a Tavily, Brave or Serper key under API keys for stronger results."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        {!data.resolvedProvider && (
          <Notice kind="error">
            The selected provider has no API key. Add the key under API keys, or choose “Auto” or keyless search.
          </Notice>
        )}
        {data.resolvedProvider === 'duckduckgo' && (
          <Notice kind="info">
            Browsing is using the built-in keyless search (DuckDuckGo, Wikipedia and Google News fallbacks). It works now,
            but a keyed provider gives more reliable results and full search snippets.
          </Notice>
        )}

        <div className="card p-5">
          <Toggle
            checked={form.enabled}
            onChange={(v) => set('enabled', v)}
            label="Enable live web browsing"
            hint="When off, no search requests are made and AXIOM says live information is unavailable."
          />
          <div className="border-t border-ink-800" />
          <Toggle
            checked={form.autoBrowse}
            onChange={(v) => set('autoBrowse', v)}
            label="Automatic browsing"
            hint="Search automatically when a question mentions recent events, prices, news, releases or asks for research. Users can always force search with the Web toggle in the chat."
          />
        </div>

        <div className="card p-5">
          <h3 className="mb-4 text-[14px] font-semibold text-mist-100">Search provider</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="label">Provider</span>
              <select className="field" value={form.provider} onChange={(e) => set('provider', e.target.value as BrowsingData['provider'])}>
                {providerOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="rounded-xl border border-ink-800 bg-ink-950/50 px-4 py-3 text-[13px]">
              <div className="text-mist-500">Available providers</div>
              <div className="mt-1 font-medium text-mist-100">{data.configuredProviders.join(', ')}</div>
              <div className="hint mt-1">Active provider: {data.resolvedProvider ?? 'none'}. Manage keys under API keys.</div>
            </div>
          </div>
        </div>

        <div className="card p-5">
          <h3 className="mb-4 text-[14px] font-semibold text-mist-100">Retrieval limits</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <NumberField label="Search results" value={form.maxResults} onChange={(v) => set('maxResults', v)} min={1} max={10} hint="Results taken from the search provider." />
            <NumberField label="Pages to retrieve" value={form.maxPages} onChange={(v) => set('maxPages', v)} min={0} max={5} hint="Top results fetched and converted to text." />
            <NumberField label="Max characters per page" value={form.maxCharsPerPage} onChange={(v) => set('maxCharsPerPage', v)} min={500} max={8000} step={100} hint="Text given to the model per source." />
            <NumberField label="Fetch timeout" value={form.fetchTimeoutMs / 1000} onChange={(v) => set('fetchTimeoutMs', v * 1000)} min={2} max={15} step={1} suffix="sec" hint="Per search request and per webpage." />
          </div>
          <p className="hint mt-3">
            Page retrieval accepts only public http(s) addresses, blocks private and internal networks, re-checks every
            redirect, and never runs scripts from webpages.
          </p>
        </div>

        <div className="flex justify-end">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save browsing settings'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================== System ============================== */

type SystemData = {
  maintenanceMode: boolean;
  publicAccess: boolean;
  maxOutputTokens: number;
  store: { mode: string; durable: boolean };
};

function SystemSection({ api }: { api: ApiFn }) {
  const [data, setData] = useState<SystemData | null>(null);
  const [form, setForm] = useState<{ maintenanceMode: boolean; publicAccess: boolean; maxOutputTokens: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const apply = useCallback((d: SystemData) => {
    setData(d);
    setForm({ maintenanceMode: d.maintenanceMode, publicAccess: d.publicAccess, maxOutputTokens: d.maxOutputTokens });
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api<SystemData>('/api/admin/system');
      if (res.ok && res.data) apply(res.data);
      else if (res.status !== 401) setMessage({ kind: 'error', text: res.error ?? 'Could not load system settings.' });
      setLoading(false);
    })();
  }, [api, apply]);

  const save = async () => {
    if (!form || busy) return;
    setBusy('save');
    setMessage(null);
    const res = await api<SystemData>('/api/admin/system', { method: 'PUT', body: form });
    if (res.ok && res.data) {
      apply(res.data);
      setMessage({ kind: 'ok', text: 'System settings saved.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not save system settings.' });
    }
    setBusy(null);
  };

  const resetConfig = async () => {
    if (busy) return;
    if (!window.confirm('Reset all configuration (models, limits, browsing, system) to defaults? The system prompt and its history are not changed.')) return;
    setBusy('reset');
    setMessage(null);
    const res = await api<SystemData>('/api/admin/system', { method: 'POST', body: { action: 'reset_config' } });
    if (res.ok && res.data) {
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Configuration reset to defaults.' });
    } else {
      setMessage({ kind: 'error', text: res.error ?? 'Could not reset configuration.' });
    }
    setBusy(null);
  };

  if (loading) return <Loading />;
  if (!form || !data) return <Notice kind="error">{message?.text ?? 'Could not load system settings.'}</Notice>;

  return (
    <div>
      <SectionHeader
        title="System settings"
        description="Access controls, maintenance mode and response limits. All configuration is stored in the durable Redis store, so changes persist across deployments."
      />
      <div className="space-y-4">
        {message && <Notice kind={message.kind}>{message.text}</Notice>}

        <div className="card p-5">
          <Toggle
            checked={form.publicAccess}
            onChange={(v) => setForm({ ...form, publicAccess: v })}
            label="Public access"
            hint="When off, the chat API refuses new requests with a clear message. The admin panel stays available."
          />
          <div className="border-t border-ink-800" />
          <Toggle
            checked={form.maintenanceMode}
            onChange={(v) => setForm({ ...form, maintenanceMode: v })}
            label="Maintenance mode"
            hint="Pauses public chat requests and shows a maintenance notice in the interface. Existing streams finish."
          />
          <div className="mt-4 max-w-xs">
            <NumberField
              label="Maximum response tokens"
              value={form.maxOutputTokens}
              onChange={(v) => setForm({ ...form, maxOutputTokens: v })}
              min={256}
              max={8192}
              step={128}
              hint="Upper bound per answer. Each model can cap this lower."
            />
          </div>
          <div className="mt-4 flex justify-end">
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={Boolean(busy) || !Number.isFinite(form.maxOutputTokens)}>
              {busy === 'save' ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </div>

        <div className="card p-5">
          <h3 className="mb-2 text-[14px] font-semibold text-mist-100">Durable store</h3>
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-mist-400">
            <span className={`badge ${data.store.durable ? 'badge-ok' : 'badge-danger'}`}>
              {data.store.mode === 'upstash' ? 'Upstash Redis' : data.store.mode === 'tcp' ? 'Redis (TCP)' : data.store.mode === 'memory' ? 'Memory (development only)' : 'Not configured'}
            </span>
            <span>
              Configuration, prompt history, sessions, model cooldowns and the global queue live here. No conversation content is stored.
            </span>
          </div>
        </div>

        <div className="card border-danger-400/20 p-5">
          <h3 className="text-[14px] font-semibold text-mist-100">Configuration reset</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-mist-400">
            Restore model pool, rate limits, queue, browsing and system settings to their built-in defaults. The system prompt
            and its version history are kept. This persists across deployments.
          </p>
          <div className="mt-3">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void resetConfig()} disabled={Boolean(busy)}>
              {busy === 'reset' ? 'Resetting…' : 'Reset configuration to defaults'}
            </button>
          </div>
        </div>

        <p className="hint">
          Service keys (Groq, Tavily, Brave, Serper) are managed under API keys and stored on the server. Only the admin
          password hash, session secret and Redis credentials stay in deployment environment variables.
        </p>
      </div>
    </div>
  );
}

/* ============================== Dashboard shell ============================== */

function Dashboard({ csrf, onSignedOut }: { csrf: string; onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const csrfRef = useRef(csrf);
  csrfRef.current = csrf;

  const api = useCallback<ApiFn>(async (path, init) => {
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = csrfRef.current;
    try {
      const res = await fetch(path, {
        method,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: { message?: string } }) | null;
      if (res.status === 401) onSignedOut();
      return {
        ok: res.ok,
        status: res.status,
        data: (res.ok ? data : null) as never,
        error: res.ok ? null : (data?.error?.message ?? `Request failed (${res.status}).`),
      };
    } catch {
      return { ok: false, status: 0, data: null, error: 'Network error. Check your connection and try again.' };
    }
  }, [onSignedOut]);

  const signOut = async () => {
    try {
      await fetch('/api/admin/session', {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': csrfRef.current },
        credentials: 'same-origin',
      });
    } catch {
      // ignore
    }
    onSignedOut();
  };

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-ink-800 bg-ink-950/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-ink-700 bg-ink-800 text-[13px] font-semibold text-sand-300">
              A
            </span>
            <span className="text-[13px] font-semibold tracking-[0.2em] text-mist-100">AXIOM</span>
            <span className="badge">Admin</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Link href="/" className="btn btn-sm" target="_blank" rel="noopener">
              Open chat
            </Link>
            <button type="button" className="btn btn-sm" onClick={() => void signOut()}>
              <LogOutIcon className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6" aria-label="Admin sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" className="nav-tab" data-active={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {tab === 'overview' && <OverviewSection api={api} />}
        {tab === 'prompt' && <PromptSection api={api} />}
        {tab === 'keys' && <KeysSection api={api} />}
        {tab === 'models' && <ModelsSection api={api} />}
        {tab === 'limits' && <LimitsSection api={api} />}
        {tab === 'browsing' && <BrowsingSection api={api} />}
        {tab === 'system' && <SystemSection api={api} />}
      </main>
    </div>
  );
}

type SessionResponse = { authenticated: boolean; csrf?: string; configured?: boolean; storeAvailable?: boolean };

export function AdminApp() {
  const [state, setState] = useState<'loading' | 'login' | 'ready'>('loading');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [configured, setConfigured] = useState(true);
  const [storeAvailable, setStoreAvailable] = useState(true);

  const check = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/session', { credentials: 'same-origin', cache: 'no-store' });
      const data = (await res.json()) as SessionResponse;
      setConfigured(data.configured !== false);
      setStoreAvailable(data.storeAvailable !== false);
      if (data.authenticated && data.csrf) {
        setCsrf(data.csrf);
        setState('ready');
      } else {
        setCsrf(null);
        setState('login');
      }
    } catch {
      setConfigured(false);
      setState('login');
    }
  }, []);

  useEffect(() => {
    void check();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [check]);

  if (state === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center text-sm text-mist-500">
        <CheckIcon className="mr-1 hidden h-4 w-4" />
        Loading…
      </div>
    );
  }
  if (state === 'login' || !csrf) {
    return (
      <LoginView
        configured={configured}
        storeAvailable={storeAvailable}
        onSuccess={(token) => {
          setCsrf(token);
          setState('ready');
        }}
      />
    );
  }
  return (
    <Dashboard
      csrf={csrf}
      onSignedOut={() => {
        setCsrf(null);
        setState('login');
      }}
    />
  );
}
