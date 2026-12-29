export type AppErrorCode = 'rate_limited' | 'unavailable' | 'queue_unavailable' | 'misconfigured' | 'bad_request' | 'timeout' | 'stream_interrupted' | 'cancelled' | 'queue_expired' | 'maintenance' | 'restricted' | 'busy' | 'server_error' | 'invalid_request' | 'not_found' | 'unauthorized' | 'forbidden' | 'locked';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly retryAfterMs?: number;

  constructor(code: AppErrorCode, message?: string, retryAfterMs?: number) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

/** Short, plain-language messages for users. No provider details, internals or stack traces. */
export function userMessageFor(code: AppErrorCode): string {
  switch (code) {
    case 'rate_limited':
      return 'Too many requests right now. Please wait a moment and try again.';
    case 'busy':
      return 'AXIOM is busy right now. Please try again in a moment.';
    case 'unavailable':
    case 'queue_unavailable':
    case 'misconfigured':
      return 'AXIOM is unavailable right now. Please try again shortly.';
    case 'bad_request':
      return 'That request could not be processed. Try shortening or rephrasing your message.';
    case 'timeout':
      return 'That took too long. Please try again.';
    case 'stream_interrupted':
      return 'The answer was cut off. Press regenerate to try again.';
    case 'queue_expired':
      return 'Something went wrong. Please send your message again.';
    case 'maintenance':
      return 'AXIOM is taking a short break. Please check back soon.';
    case 'restricted':
      return 'AXIOM is not open to the public right now.';
    case 'invalid_request':
      return 'That request is not valid.';
    case 'not_found':
      return 'Not found.';
    case 'unauthorized':
      return 'Please sign in.';
    case 'forbidden':
      return 'You do not have permission to do that.';
    case 'locked':
      return 'Too many attempts. Please try again later.';
    case 'cancelled':
      return 'The request was cancelled.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
