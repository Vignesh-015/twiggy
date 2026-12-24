import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { env } from '../env.js';

export interface ProviderCandidate {
  provider: 'gemini' | 'groq';
  modelId: string;
  model: LanguageModel;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

/**
 * Returns ordered LLM candidates from env: Gemini by default, Groq as fallback on rate limits.
 * Never logs or returns API keys.
 */
export function getModelCandidates(): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = [];

  if (env.GEMINI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY });
    candidates.push({
      provider: 'gemini',
      modelId: env.GEMINI_MODEL,
      model: google(env.GEMINI_MODEL),
      // Approximate published pricing for flash-lite class models (USD per 1M tokens)
      inputUsdPer1M: 0.1,
      outputUsdPer1M: 0.4,
    });
  }

  if (env.GROQ_API_KEY) {
    const groq = createGroq({ apiKey: env.GROQ_API_KEY });
    candidates.push({
      provider: 'groq',
      modelId: env.GROQ_MODEL,
      model: groq(env.GROQ_MODEL),
      // Approximate pricing for Llama 3.3 70B / OSS-120B class models on Groq (USD per 1M tokens)
      inputUsdPer1M: 0.59,
      outputUsdPer1M: 0.79,
    });
  }

  if (candidates.length === 0) {
    throw new Error(
      'No LLM API key configured. Set GEMINI_API_KEY (default) and/or GROQ_API_KEY (fallback) in .env.',
    );
  }

  return candidates;
}

export function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const record = err as {
    statusCode?: number;
    status?: number;
    message?: string;
    cause?: { statusCode?: number; status?: number; message?: string };
    data?: { error?: { code?: number; status?: string } };
  };

  const status =
    record.statusCode ??
    record.status ??
    record.cause?.statusCode ??
    record.cause?.status ??
    record.data?.error?.code;

  if (status === 429 || status === 503) {
    return true;
  }

  const name = (err as { name?: string }).name ?? '';
  const text = `${name} ${record.message ?? ''} ${record.cause?.message ?? ''} ${record.data?.error?.status ?? ''}`.toLowerCase();
  return (
    text.includes('429') ||
    text.includes('rate limit') ||
    text.includes('resource_exhausted') ||
    text.includes('quota') ||
    text.includes('too many requests')
  );
}

/**
 * Returns true for errors where switching to the fallback provider (Groq) is safe:
 * rate limits/429/503, timeouts, or aborted streams from the primary provider.
 */
export function shouldFallbackToNextProvider(err: unknown): boolean {
  if (isRateLimitError(err)) {
    return true;
  }
  if (!err || typeof err !== 'object') {
    return false;
  }
  const rec = err as { name?: string; message?: string; cause?: { name?: string; message?: string } };
  const text = `${rec.name ?? ''} ${rec.message ?? ''} ${rec.cause?.name ?? ''} ${rec.cause?.message ?? ''}`.toLowerCase();
  return (
    text.includes('timeout') ||
    text.includes('aborterror') ||
    text.includes('aborted') ||
    text.includes('fetch failed') ||
    text.includes('stream_aborted')
  );
}

export function estimateCostUsd(
  candidate: ProviderCandidate,
  promptTokens: number,
  completionTokens: number,
): number {
  const cost =
    (promptTokens / 1_000_000) * candidate.inputUsdPer1M +
    (completionTokens / 1_000_000) * candidate.outputUsdPer1M;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
