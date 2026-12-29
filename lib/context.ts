import type { HistoryMessage, WireMessage } from './types';
import type { ModelPoolEntry } from './config';

const SAFETY_MARGIN_TOKENS = 192;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4) + 1;
}

/** Effective output cap for a model, bounded by the model and context window. */
export function effectiveMaxOutput(entry: ModelPoolEntry, systemMaxOutput: number): number {
  const windowCap = Math.max(256, Math.floor(entry.contextWindow / 4));
  return Math.max(128, Math.min(systemMaxOutput, entry.maxOutput, windowCap));
}

/**
 * Build the Groq message list for a specific model: system prompt plus the most
 * recent conversation context that fits the model's context window.
 * Returns null when even the system prompt + latest user message cannot fit.
 */
export function buildWireMessages(opts: {
  system: string;
  history: HistoryMessage[];
  entry: ModelPoolEntry;
  maxOutputTokens: number;
}): { messages: WireMessage[]; maxOutputTokens: number; dropped: number } | null {
  const budget = opts.entry.contextWindow - opts.maxOutputTokens - SAFETY_MARGIN_TOKENS;
  const systemTokens = estimateTokens(opts.system);
  if (budget - systemTokens < 32) return null;

  let remaining = budget - systemTokens;
  const kept: HistoryMessage[] = [];
  let dropped = 0;

  for (let i = opts.history.length - 1; i >= 0; i--) {
    const msg = opts.history[i];
    const msgTokens = estimateTokens(msg.content) + 4;
    const isLatestUser = i === opts.history.length - 1;
    if (msgTokens > remaining) {
      if (isLatestUser) {
        // The latest user message must fit: truncate it to the remaining budget.
        const maxChars = Math.max(200, (remaining - 8) * 4);
        if (remaining < 48) return null;
        kept.unshift({ role: msg.role, content: msg.content.slice(0, maxChars) });
        remaining = 0;
        break;
      }
      dropped = i + 1;
      break;
    }
    kept.unshift(msg);
    remaining -= msgTokens;
  }

  if (kept.length === 0) return null;
  const messages: WireMessage[] = [{ role: 'system', content: opts.system }, ...kept.map((m) => ({ role: m.role, content: m.content }))];
  return { messages, maxOutputTokens: opts.maxOutputTokens, dropped };
}
