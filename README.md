# AXIOM — Think clearly. Know better.

AXIOM is a production AI chat assistant: brutally honest, direct, able to research the live web, and private by default (no accounts, no server-side chat history, conversations stay in the browser). It runs on Next.js with Groq for inference, a Redis-backed global request queue, and a protected admin panel for the system prompt, API keys, models, rate limits, browsing and system controls.

## Stack

- Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS v4
- Groq Chat Completions API with multi-model rotation and cooldowns (server-side fetch)
- Upstash Redis REST (production) or TCP Redis (local dev) for queue, config, prompts, stats, sessions and admin-managed keys
- Web research: keyless search (DuckDuckGo Lite, then Wikipedia and Google News RSS backups) or Tavily / Brave Search / Serper with an API key; SSRF-safe page fetching
- `@node-rs/argon2` for the admin password verifier (Argon2id)
- React Markdown + remark-gfm + rehype-highlight for answers
- Vitest for the test suite

## Request flow

1. The browser sends the message history (last 10 exchanges, from IndexedDB) to `POST /api/chat`.
2. The server creates an opaque queue ticket and the browser waits. Redis Lua scripts guarantee one global active Groq request, FIFO ordering, and a minimum interval (default 5 s) between dispatches across every server instance.
3. When the ticket reaches the head, the server optionally runs live web research (search API → safe page fetch → extracted text), builds the system prompt (fixed safety rules + editable personality prompt + runtime context with current date and sources), and streams the answer from Groq over SSE.
4. If a model is rate-limited, unavailable or too small for the context, the next enabled model is tried. A rate-limited model is never retried in the same request.
5. The answer streams back token by token and is saved only in the browser's IndexedDB. The model name is never sent to the browser.

## Features

- **Brutally honest personality**: the default prompt values truth over comfort, challenges false premises, admits uncertainty, mirrors the user's style (including casual language when the user uses it), and stays respectful. Editable live in the admin panel with version history, restore, publish and reset.
- **Global FIFO queue**: sequential, durable, distributed. Configurable interval, queue length, reconnect window, ticket lifetime and lease.
- **Model rotation**: round-robin across enabled Groq models with automatic fallback, cooldowns and per-model cooldown state; discover available models from Groq. Model names are visible only to the admin, never to chat users.
- **Live web browsing**: works out of the box with keyless search (DuckDuckGo Lite, then Wikipedia and Google News RSS backups — some cloud hosts block DuckDuckGo, so the backups matter on Vercel); adding a Tavily, Brave or Serper key improves quality. Pages are fetched server-side with SSRF protection (public http/https only, private IP blocking, DNS re-checks, redirect re-validation, size and time limits, no script execution). Sources are shown as citations. If live data cannot be retrieved, AXIOM says so plainly and never invents sources.
- **Admin-managed API keys**: Groq and search provider keys can be entered in the admin panel (write-only; stored server-side in Redis; only the last 4 characters are shown). Environment variables remain a fallback. New Groq keys are verified against Groq before saving.
- **Privacy-first**: no accounts, emails, analytics or ads. No conversation content is stored server-side or logged. Last 10 exchanges in IndexedDB; web toggle preference in localStorage; clear and export (Markdown) controls. See `/privacy`.
- **Admin panel** at `/admin`: Overview (aggregate counters and model health), System prompt, API keys, Models, Rate limits, Web browsing, System (public access, maintenance mode, max output tokens, config reset).

## Getting started (local)

```bash
npm install
cp .env.example .env.local
```

1. **Admin credential** (required): generate the password hash and session secret. Run once and keep the password safe — it is shown only once:

   ```bash
   AXIOM_CREDENTIAL_FILE=.axiom-admin-credential npm run admin:hash
   cat .axiom-admin-credential   # delete the file after saving the password
   ```

   Copy `ADMIN_PASSWORD_HASH` and `ADMIN_SESSION_SECRET` into `.env.local`. In that file, escape every `$` in the hash as `\$` (`ADMIN_PASSWORD_HASH=\$argon2id\$v=19\$...`) so Next.js does not expand it. In the Vercel dashboard, paste the plain value unchanged.

2. **Data store**: production needs Upstash Redis REST (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`). For local development you can use a local Redis instead: `redis-server --port 6379` and `REDIS_URL=redis://127.0.0.1:6379`. In production without a durable store, AXIOM returns 503 (there is no silent in-memory fallback).

3. **Groq key** (required for chat): either set `GROQ_API_KEY` in `.env.local`, or start the app, sign in at `/admin` and add the key under **API keys**. Get one at <https://console.groq.com/keys>.

4. **Web search** (optional): no key is needed — browsing uses keyless search (DuckDuckGo Lite, then Wikipedia and Google News RSS) by default. For stronger results add a Tavily (<https://app.tavily.com>), Brave or Serper key under **API keys** (or as environment variables).

5. Start:

   ```bash
   npm run dev        # http://127.0.0.1:3000
   ```

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Production | Durable store (queue, config, prompts, stats, sessions, admin-managed keys). `KV_REST_API_URL` / `KV_REST_API_TOKEN` are accepted as fallbacks. |
| `REDIS_URL` | Local dev only | TCP Redis for local development and tests. |
| `ADMIN_PASSWORD_HASH` | Yes | Argon2id PHC string of the admin password. |
| `ADMIN_SESSION_SECRET` | Yes | 32-byte hex secret that signs admin session cookies. |
| `ADMIN_SESSION_TTL_MINUTES` | No | Session lifetime (default 480). |
| `GROQ_API_KEY` | Fallback | Groq API key. Admin panel value takes priority. |
| `TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY` / `SERPER_API_KEY` | Fallback | Search keys. Admin panel values take priority. |
| `SEARCH_PROVIDER` | No | `auto` (default), `tavily`, `brave`, `serper`, `duckduckgo`. |
| `TEST_REDIS_URL` | Tests | Redis URL for queue integration tests (e.g. `redis://127.0.0.1:6399/15`). |

Admin credential generation prints a random 256-bit password (64 hex characters) once and only stores its Argon2id hash. Never commit `.env*`, `.axiom-admin-credential` or any generated secret; `.gitignore` covers them.

## Admin panel

Sign in at `/admin` with the generated password. Sessions are server-side, HttpOnly, SameSite=Strict (Secure in production) cookies with expiry and sign-out; mutations require a CSRF token and same-origin check; sign-in is throttled.

- **Overview**: request/queue counters, token totals, search counters, model health, store status, maintenance notice, quick warnings.
- **System prompt**: edit and publish the personality prompt, view version history (last 30 versions), load, restore, reset to the built-in default. Fixed safety rules are displayed read-only and are always placed before the editable prompt.
- **API keys**: set, replace or remove the Groq, Tavily, Brave and Serper keys; test the Groq key. Keys are write-only from the browser.
- **Models**: discover Groq models, enable/disable, choose the default, set rotation order (round-robin), see cooldowns and usage counts.
- **Rate limits**: client per-IP limits (minute/hour/day), queue interval, max queue length, reconnect window, ticket lifetime, processing lease, fallback count, request timeout and cooldown durations.
- **Web browsing**: enable/disable, automatic browsing, provider choice, results/pages/characters/timeout limits.
- **System**: public access, maintenance mode, max response tokens, configuration reset to defaults.

## Security and privacy notes

- No conversation content is written to Redis, logs, metrics or the admin panel. Queue entries are opaque tickets only. Error logs contain error codes/messages from internal errors, never prompt content.
- Page retrieval validates URLs before every request and redirect, resolves DNS and blocks private/loopback/link-local/metadata ranges.
- CSP and security headers are configured in `next.config.ts`.
- IPs used for rate limiting are keyed HMAC hashes, never stored raw.
- Messages are sent to Groq for inference; search queries go to the configured search provider; top result pages are fetched from the server. See `/privacy` for details and provider links.
- API keys saved in the admin panel are stored server-side in the Redis store, not encrypted at rest — protect the Upstash credentials. Keys are never returned by any API (only masked last 4 characters).

## Tests and checks

```bash
npm run lint
npx tsc --noEmit
TEST_REDIS_URL=redis://127.0.0.1:6399/15 npx vitest run   # start a local Redis on 6399 for the Redis queue contract tests
npm run build
```

The suite covers SSRF protection, content extraction and date normalization, browsing decisions, prompt composition and versioning, config validation, rate limiting, Groq error mapping, model rotation/fallback, queue semantics on both memory and Redis drivers, admin auth (session, CSRF, same-origin), admin-managed keys, and the search provider fallback/parser.

## Deploy to Vercel

1. Import the GitHub repository into Vercel (or run `vercel link` and `vercel --prod`).
2. Create an Upstash Redis database (Vercel Marketplace or <https://console.upstash.com>) and add `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET` to the Vercel project. Optionally add `GROQ_API_KEY` and search keys, or add them later in `/admin`.
3. Deploy. Then open `/admin` → **API keys** and add the Groq key (and an optional search key). Browsing works immediately through keyless search even without a search key.
4. Verify `/`, `/api/status`, chat streaming, sources, and `/admin`.

`app/api/chat/route.ts` sets `maxDuration = 300`; lower it if the Vercel plan does not allow 300 seconds (60 seconds is fine for most answers; long searches and answers then reconnect automatically).

## Project structure

```
app/                 Next.js app router pages and API routes
  api/chat/          SSE chat endpoint (+ cancel) with global queue wait/acquire/release
  api/admin/         Protected admin endpoints (login, session, overview, prompt, keys, models, limits, browsing, system)
  api/status/        Public runtime flags
  privacy/           Privacy page
components/          Chat UI, admin UI, markdown renderer, icons
lib/
  groq.ts            Groq client and error classification
  rotation.ts        Model rotation, fallback, cooldown logic
  context.ts         Context-window budget trimming
  prompts.ts         Safety prompt, default personality prompt, runtime prompt, versioning
  secrets.ts         Admin-managed service keys (admin store first, env fallback)
  config.ts          Validated durable config model
  store/             KV drivers (Upstash REST, TCP Redis, memory) + Lua scripts + global queue
  search/            Providers, keyless search fallbacks, SSRF-safe fetch, extraction, browse decision
  client/storage.ts  IndexedDB conversation + localStorage prefs
scripts/             Admin credential generator
tests/               Vitest suite
```
