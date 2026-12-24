import { describe, expect, it } from 'vitest';
import {
  estimateCostUsd,
  isRateLimitError,
  shouldFallbackToNextProvider,
} from '../../src/server/agent/providers.js';

describe('LLM provider fallback helpers', () => {
  it('detects 429, 503, and quota/rate-limit errors', () => {
    expect(isRateLimitError({ statusCode: 429, message: 'Too many requests' })).toBe(true);
    expect(isRateLimitError({ cause: { status: 503 } })).toBe(true);
    expect(isRateLimitError({ message: 'RESOURCE_EXHAUSTED quota exceeded' })).toBe(true);
    expect(isRateLimitError({ statusCode: 400, message: 'Invalid argument' })).toBe(false);
    expect(isRateLimitError(null)).toBe(false);
  });

  it('triggers fallback on 429, 503, quota, timeout, and aborted streams', () => {
    const abortErr = new Error('LLM stream aborted before completion.');
    abortErr.name = 'AbortError';
    expect(shouldFallbackToNextProvider(abortErr)).toBe(true);
    expect(shouldFallbackToNextProvider(new Error('The operation was aborted due to timeout'))).toBe(true);
    expect(shouldFallbackToNextProvider({ statusCode: 429 })).toBe(true);
    expect(shouldFallbackToNextProvider({ statusCode: 400, message: 'Bad request' })).toBe(false);
  });

  it('estimates token cost in USD', () => {
    const cost = estimateCostUsd(
      {
        provider: 'gemini',
        modelId: 'gemini-3.1-flash-lite',
        model: {} as never,
        inputUsdPer1M: 0.1,
        outputUsdPer1M: 0.4,
      },
      1000,
      500,
    );
    expect(cost).toBeCloseTo(0.0003, 6);
  });
});

