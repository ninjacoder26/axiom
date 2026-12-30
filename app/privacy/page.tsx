import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'AXIOM — Privacy',
  description: 'How AXIOM handles your data: local-first conversations, no accounts, no trackers, and a clear description of what is sent to Groq and web search providers.',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-ink-800 pt-7">
      <h2 className="text-[17px] font-semibold tracking-tight text-mist-50">{title}</h2>
      <div className="mt-3 space-y-3 text-[14.5px] leading-relaxed text-mist-300">{children}</div>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh">
      <header className="border-b border-ink-800/80">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between px-4 sm:px-5">
          <Link href="/" className="flex items-center gap-2.5" aria-label="AXIOM home">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-ink-700 bg-ink-800 text-[13px] font-semibold text-mist-50">
              A
            </span>
            <span className="text-[13px] font-semibold tracking-[0.2em] text-mist-100">AXIOM</span>
          </Link>
          <Link href="/" className="text-[13px] text-mist-400 transition-colors hover:text-mist-100">
            ← Back to chat
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 pb-20 pt-10 sm:px-5">
        <p className="text-[11.5px] font-medium uppercase tracking-[0.16em] text-sand-400">Privacy</p>
        <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-mist-50">Privacy at AXIOM</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-mist-300">
          AXIOM is built to keep your conversations on your device. There are no accounts, no usernames, no email
          addresses, no trackers and no server-side chat history. This page explains exactly what stays in your browser
          and what leaves it.
        </p>

        <div className="mt-9 space-y-8">
          <Section title="What stays in your browser">
            <ul className="list-disc space-y-1.5 pl-5 marker:text-mist-500">
              <li>
                <strong className="text-mist-100">Conversation:</strong> your latest 10 message exchanges (you and AXIOM) are
                saved in this browser using IndexedDB. Nothing is written to a database on our server.
              </li>
              <li>
                <strong className="text-mist-100">Preferences:</strong> your web-search toggle is kept in localStorage.
              </li>
              <li>
                <strong className="text-mist-100">Control:</strong> you can export the conversation as Markdown or delete
                everything stored in this browser at any time with the clear button. Clearing removes the saved conversation
                and preferences from IndexedDB and localStorage.
              </li>
              <li>
                Clearing site data in your browser settings removes the same information. A private or incognito window keeps
                nothing after it closes.
              </li>
            </ul>
          </Section>

          <Section title="What leaves your browser">
            <p>
              To answer you, AXIOM must send data to the services that generate and retrieve information. This is necessary
              for the product to work:
            </p>
            <ul className="list-disc space-y-1.5 pl-5 marker:text-mist-500">
              <li>
                <strong className="text-mist-100">Groq (AI inference):</strong> when you send a message, your message and the
                relevant recent conversation context (up to the last few exchanges needed for the reply), are sent over HTTPS
                through the AXIOM server to Groq&apos;s API to generate the answer. The system prompt and, when browsing is
                used, the retrieved source text are included in that request.
              </li>
              <li>
                <strong className="text-mist-100">Web search provider:</strong> when live browsing is used (automatically
                for questions about current events, prices, news and similar topics, or when you switch web search to
                On), a search query derived from your message is sent to the configured search provider. AXIOM currently
                supports Tavily, Brave Search and Serper, and falls back to keyless search (DuckDuckGo Lite, then Wikipedia and
                Google News RSS) when no search key is set; the
                administrator chooses the provider. AXIOM&apos;s server then fetches the top result pages to extract readable
                text. Those page requests come from the server, not from your browser.
              </li>
              <li>
                <strong className="text-mist-100">No extra identifiers:</strong> AXIOM does not send usernames, real names,
                email addresses, account IDs or device fingerprints to Groq or the search provider. Requests contain the
                message text and conversation context only.
              </li>
            </ul>
            <p className="rounded-xl border border-ink-800 bg-ink-900 p-4 text-[13.5px] text-mist-300">
              Be accurate about this: AXIOM is not fully offline. Your messages do leave your browser when you send them.
              Do not share sensitive personal, medical, financial or confidential information that you do not want processed
              by third-party AI and search providers.
            </p>
          </Section>

          <Section title="What our server and hosting keep">
            <ul className="list-disc space-y-1.5 pl-5 marker:text-mist-500">
              <li>
                <strong className="text-mist-100">No conversation storage.</strong> Messages exist only in memory while a
                reply is generated. They are not written to a database, a queue, a cache or logs.
              </li>
              <li>
                <strong className="text-mist-100">No message content in logs.</strong> Operational logs contain error codes
                only. Conversation text, prompts, search queries and retrieved page text are never logged.
              </li>
              <li>
                <strong className="text-mist-100">Aggregate counters.</strong> The admin panel shows totals such as request
                count, success and failure count, token usage, rate-limit events and per-model counters. These are numbers
                only and never contain message content.
              </li>
              <li>
                <strong className="text-mist-100">Rate limiting.</strong> To prevent abuse, your IP address is converted
                into a keyed one-way hash (HMAC) and used for short-lived request counters (minute, hour, day). The raw IP
                address is not stored alongside your messages, and the hash is not used for any other purpose.
              </li>
              <li>
                <strong className="text-mist-100">Request queue.</strong> Pending requests wait in a global queue. A queue
                entry is a random ticket ID with a timestamp and state only (waiting, processing, done, failed, cancelled).
                A queue ticket expires after a short time and contains no message content.
              </li>
              <li>
                <strong className="text-mist-100">Hosting.</strong> The app runs on Vercel and stores its configuration in
                Upstash Redis. Standard technical request logs (such as IP address, time and URL path) may be processed by
                our hosting provider for security and operations, subject to their own policies. AXIOM does not add
                analytics or advertising trackers of any kind.
              </li>
            </ul>
          </Section>

          <Section title="Admin panel">
            <p>
              The admin area at <code className="code-inline">/admin</code> uses a single owner password. Only an Argon2id
              verifier of that password is stored in protected server configuration; the password itself is never stored in
              the application or its database. Service API keys (Groq, search providers) are managed in the admin panel and
              stored server-side in the Redis store; they are never sent back to a browser. Signing in sets a signed,
              HttpOnly, SameSite=Strict cookie (Secure in production) that expires automatically. Sessions are invalidated
              on sign-out. Admin features never display or store chat content.
            </p>
          </Section>

          <Section title="Third-party providers and retention">
            <p>
              AXIOM relies on third-party providers. Their handling and retention of data is governed by their own terms and
              privacy policies, which can change independently of AXIOM:
            </p>
            <ul className="list-disc space-y-1.5 pl-5 marker:text-mist-500">
              <li>
                <strong className="text-mist-100">Groq</strong> — AI inference provider:{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://groq.com/privacy-policy/" target="_blank" rel="noopener noreferrer nofollow">
                  groq.com/privacy-policy
                </a>{' '}
                and{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://console.groq.com/docs/your-data" target="_blank" rel="noopener noreferrer nofollow">
                  Groq data documentation
                </a>
                .
              </li>
              <li>
                <strong className="text-mist-100">Search provider</strong> — one of{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://tavily.com/privacy" target="_blank" rel="noopener noreferrer nofollow">
                  Tavily
                </a>
                ,{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://brave.com/search/api/" target="_blank" rel="noopener noreferrer nofollow">
                  Brave Search API
                </a>
                ,{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://serper.dev/" target="_blank" rel="noopener noreferrer nofollow">
                  Serper
                </a>{' '}
                or{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://duckduckgo.com/privacy" target="_blank" rel="noopener noreferrer nofollow">
                  DuckDuckGo
                </a>
                ,{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://foundation.wikimedia.org/wiki/Policy:Privacy_policy" target="_blank" rel="noopener noreferrer nofollow">
                  Wikipedia
                </a>{' '}
                or{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer nofollow">
                  Google News
                </a>{' '}
                (keyless fallbacks), as configured by the site owner. Only the search query is sent to the provider; page
                retrieval happens from AXIOM&apos;s server.
              </li>
              <li>
                <strong className="text-mist-100">Vercel</strong> (hosting) and <strong className="text-mist-100">Upstash</strong>{' '}
                (configuration and queue storage):{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://vercel.com/legal/privacy-policy" target="_blank" rel="noopener noreferrer nofollow">
                  Vercel privacy policy
                </a>
                ,{' '}
                <a className="text-sand-300 underline decoration-sand-300/40 underline-offset-2" href="https://upstash.com/trust/privacy.pdf" target="_blank" rel="noopener noreferrer nofollow">
                  Upstash privacy policy
                </a>
                .
              </li>
            </ul>
            <p>
              We do not claim that data never leaves your browser, and we do not control how long a provider keeps data it
              receives. Check the linked policies for current retention terms. Page content fetched from the web is treated
              as untrusted data and is never executed.
            </p>
          </Section>

          <Section title="Security">
            <p>
              Traffic is encrypted with HTTPS. Security headers restrict scripts and framing. Admin endpoints require a valid
              server-side session, same-origin checks and a CSRF token. Sign-in attempts are throttled. API keys stay on the
              server and are never exposed to the browser. Webpage retrieval blocks private and internal network addresses
              and re-validates every redirect to protect against server-side request forgery.
            </p>
          </Section>

          <Section title="Changes">
            <p>
              If this policy or the way AXIOM handles data changes, this page will be updated. Because AXIOM has no user
              accounts, there is no way to contact users individually about changes.
            </p>
          </Section>
        </div>

        <div className="mt-10 border-t border-ink-800 pt-6">
          <div className="flex items-center gap-2">
            <Link href="/" className="btn btn-sm">
              ← Back to AXIOM
            </Link>
            <Link href="/admin" className="btn btn-sm">
              Admin panel
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
