import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { AppError, userMessageFor, type AppErrorCode } from './errors';

export function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export function errorResponse(status: number, code: AppErrorCode | string, message?: string, headers: Record<string, string> = {}): NextResponse {
  return jsonResponse({ error: { code, message: message ?? userMessageFor(code as AppErrorCode) } }, status, headers);
}

export type JsonReadResult = { ok: true; data: unknown } | { ok: false; error: 'too_large' | 'invalid_json' };

/** Read and parse a JSON body with a hard byte limit. */
export async function readJson(req: Request, maxBytes: number): Promise<JsonReadResult> {
  const lenHeader = req.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > maxBytes) return { ok: false, error: 'too_large' };
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false, error: 'too_large' };
  if (!text.trim()) return { ok: false, error: 'invalid_json' };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

export function getClientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first && first.length <= 100) return first;
  }
  const real = req.headers.get('x-real-ip')?.trim();
  if (real && real.length <= 100) return real;
  return '127.0.0.1';
}

/** Pseudonymous client identifier for rate limiting. The raw IP is never stored. */
export function hashIp(ip: string): string {
  const salt = process.env.ADMIN_SESSION_SECRET?.trim() || 'axiom-local-ip-salt';
  return crypto.createHmac('sha256', salt).update(ip).digest('hex').slice(0, 32);
}

function requestHost(req: Request): string | null {
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  return host ? host.split(',')[0].trim() : null;
}

/** Verify that a mutating browser request comes from the same origin. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = requestHost(req);
  if (!origin || !host) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.host !== host) return false;
  const expectedProto = (req.headers.get('x-forwarded-proto') ?? (process.env.NODE_ENV === 'production' ? 'https' : 'http')).split(',')[0].trim();
  return parsed.protocol === `${expectedProto}:`;
}

/** Log only a safe error code — never payloads, message content, stacks or secrets. */
export function logError(scope: string, err: unknown): void {
  let code = 'unknown';
  if (err instanceof AppError) code = err.code;
  else if (err instanceof Error) {
    code = err.name === 'Error' ? 'error' : err.name;
    if (/^store_|^memory_/.test(err.message)) code = err.message.split(':').slice(0, 2).join(':').slice(0, 48);
  }
  console.error(`[axiom] ${scope}: ${code}`);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
