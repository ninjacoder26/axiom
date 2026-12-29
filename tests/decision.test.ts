import { describe, expect, it } from 'vitest';
import { buildSearchQuery, needsBrowsing } from '@/lib/search/decision';

describe('needsBrowsing', () => {
  it('never browses when the user turns search off', () => {
    expect(needsBrowsing('latest news today', 'off', true)).toBe(false);
  });

  it('always browses when the user turns search on', () => {
    expect(needsBrowsing('what is 2 + 2?', 'on', true)).toBe(true);
  });

  it('auto-browses for time-sensitive and research questions', () => {
    for (const q of [
      'What is the latest news on the AI chip market?',
      'What is the price of Bitcoin right now?',
      'Search the web for the 2026 Champions League final result',
      'Who won the election yesterday?',
      'What is the weather in Mumbai tomorrow?',
      'Release date of the next iPhone in 2026',
    ]) {
      expect(needsBrowsing(q, 'auto', true), q).toBe(true);
    }
  });

  it('does not browse for timeless questions in auto mode', () => {
    for (const q of ['Explain why correlation does not imply causation', 'Write a Python function to reverse a string', 'What is a prime number?']) {
      expect(needsBrowsing(q, 'auto', true), q).toBe(false);
    }
  });

  it('respects the automatic browsing switch', () => {
    expect(needsBrowsing('latest news today', 'auto', false)).toBe(false);
    expect(needsBrowsing('latest news today', 'on', false)).toBe(true);
  });
});

describe('buildSearchQuery', () => {
  it('strips conversational search prefixes', () => {
    expect(buildSearchQuery('Search the web for the latest AI news?')).toBe('the latest AI news');
    expect(buildSearchQuery('Can you look up the weather in Paris tomorrow')).toBe('the weather in Paris tomorrow');
    expect(buildSearchQuery('please find information about quantum computing')).toBe('quantum computing');
  });

  it('keeps ordinary questions and limits length', () => {
    expect(buildSearchQuery('What is the current price of Ethereum?')).toBe('What is the current price of Ethereum');
    expect(buildSearchQuery('a'.repeat(500)).length).toBeLessThanOrEqual(300);
    expect(buildSearchQuery('?').length).toBeGreaterThanOrEqual(1);
  });
});
