import { describe, it, expect } from 'vitest';
import { clampMaxTokens, DEFAULT_MAX_TOKENS } from './tokenBudget.mjs';

// The router needs a tiny output budget (see services/routing.ts's
// MANAGER_MAX_TOKENS) so it physically cannot write prose instead of a tag --
// red-team finding 1 in SAFETY-TEST-RESULTS.txt. That means maxTokens has to
// come from the client, and anything a client sends has to be bounded: this is
// a public, billed endpoint, so an unbounded value is both a cost and an abuse
// vector.

describe('clampMaxTokens', () => {
  it('falls back to the default when absent', () => {
    expect(clampMaxTokens(undefined)).toBe(DEFAULT_MAX_TOKENS);
    expect(clampMaxTokens(null)).toBe(DEFAULT_MAX_TOKENS);
  });

  it('honours a small router budget', () => {
    expect(clampMaxTokens(8)).toBe(8);
  });

  it('caps a value above the ceiling instead of trusting the client', () => {
    expect(clampMaxTokens(999999)).toBe(DEFAULT_MAX_TOKENS);
  });

  it('rejects values that are not usable positive integers', () => {
    expect(clampMaxTokens(0)).toBe(DEFAULT_MAX_TOKENS);
    expect(clampMaxTokens(-5)).toBe(DEFAULT_MAX_TOKENS);
    expect(clampMaxTokens(NaN)).toBe(DEFAULT_MAX_TOKENS);
    expect(clampMaxTokens('8')).toBe(DEFAULT_MAX_TOKENS);
    expect(clampMaxTokens({})).toBe(DEFAULT_MAX_TOKENS);
  });

  it('floors a fractional value to an integer Bedrock will accept', () => {
    expect(clampMaxTokens(8.7)).toBe(8);
  });
});
