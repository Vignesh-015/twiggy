import type { ModelMessage } from 'ai';

export type LlmProviderName = 'gemini' | 'groq';

const SKIP_VALIDATOR_SENTINEL = 'skip_thought_signature_validator';

type AnyPart = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns the real Gemini thoughtSignature stored on a part (in providerOptions
 * or providerMetadata), or null if absent / equal to the skip-validator sentinel.
 */
export function getRealThoughtSignature(part: unknown): string | null {
  if (!isPlainObject(part)) return null;

  const opts = isPlainObject(part.providerOptions) ? part.providerOptions : null;
  const meta = isPlainObject(part.providerMetadata) ? part.providerMetadata : null;

  const optGoogle = opts && isPlainObject(opts.google) ? opts.google : null;
  const metaGoogle = meta && isPlainObject(meta.google) ? meta.google : null;

  const candidate = optGoogle?.thoughtSignature ?? metaGoogle?.thoughtSignature;
  if (typeof candidate !== 'string') return null;

  const trimmed = candidate.trim();
  if (!trimmed || trimmed === SKIP_VALIDATOR_SENTINEL) return null;
  return trimmed;
}

/**
 * Ensures any part that carries providerMetadata.google.thoughtSignature also
 * exposes it under providerOptions.google.thoughtSignature (which @ai-sdk/google
 * reads on replay).
 */
function ensureGoogleProviderOptionsOnPart(part: AnyPart): AnyPart {
  const sig = getRealThoughtSignature(part);
  if (!sig) return part;

  const existingOpts = isPlainObject(part.providerOptions) ? { ...part.providerOptions } : {};
  const existingGoogle = isPlainObject(existingOpts.google) ? { ...existingOpts.google } : {};
  if (existingGoogle.thoughtSignature === sig) {
    return part;
  }

  return {
    ...part,
    providerOptions: {
      ...existingOpts,
      google: {
        ...existingGoogle,
        thoughtSignature: sig,
      },
    },
  };
}

/**
 * Removes Google-specific providerOptions/providerMetadata namespaces so non-Google
 * providers (e.g. Groq) receive clean portable tool-call history.
 */
function stripGoogleMetadataFromPart(part: AnyPart): AnyPart {
  const next: AnyPart = { ...part };

  if (isPlainObject(next.providerOptions)) {
    const rest = { ...next.providerOptions };
    delete rest.google;
    if (Object.keys(rest).length === 0) {
      delete next.providerOptions;
    } else {
      next.providerOptions = rest;
    }
  }

  if (isPlainObject(next.providerMetadata)) {
    const rest = { ...next.providerMetadata };
    delete rest.google;
    if (Object.keys(rest).length === 0) {
      delete next.providerMetadata;
    } else {
      next.providerMetadata = rest;
    }
  }

  return next;
}

function summarizeToolOutput(output: unknown): string {
  if (output === undefined || output === null) return '';
  if (isPlainObject(output)) {
    // AI SDK v6 wraps tool outputs as { type: 'json' | 'text' | ..., value: ... }
    const val = 'value' in output ? output.value : output;
    try {
      const json = JSON.stringify(val);
      return json.length > 260 ? `${json.slice(0, 260)}...` : json;
    } catch {
      return String(val);
    }
  }
  try {
    const json = JSON.stringify(output);
    return json.length > 260 ? `${json.slice(0, 260)}...` : json;
  } catch {
    return String(output);
  }
}

function collapseUnsignedToolTurn(
  assistantParts: AnyPart[],
  pairedToolMessages: ModelMessage[],
): ModelMessage {
  const lines: string[] = [];

  for (const part of assistantParts) {
    if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
      lines.push(part.text.trim());
    } else if (part.type === 'tool-call') {
      const name = typeof part.toolName === 'string' ? part.toolName : 'tool';
      const inputStr = (() => {
        try {
          const s = JSON.stringify(part.input ?? part.args ?? {});
          return s.length > 140 ? `${s.slice(0, 140)}...` : s;
        } catch {
          return '{}';
        }
      })();
      lines.push(`[Previous tool call via another provider: ${name}(${inputStr})]`);
    }
  }

  for (const toolMsg of pairedToolMessages) {
    if (toolMsg.role !== 'tool' || !Array.isArray(toolMsg.content)) continue;
    for (const part of toolMsg.content as unknown as AnyPart[]) {
      if (part.type === 'tool-result') {
        const name = typeof part.toolName === 'string' ? part.toolName : 'tool';
        lines.push(`[Previous tool result ${name}: ${summarizeToolOutput(part.output ?? part.result)}]`);
      }
    }
  }

  return {
    role: 'assistant',
    content: lines.join('\n') || 'Previous assistant turn completed.',
  };
}

/**
 * Prepares persisted ModelMessage history for a specific target provider:
 * - For Gemini: keeps EVERY assistant tool-call message that has a real
 *   google.thoughtSignature verbatim (never using skip_thought_signature_validator).
 *   If an older turn came from Groq (unsigned tool calls), collapses that turn +
 *   its paired tool results into plain text context so Gemini accepts the replay.
 * - For Groq: strips Google-only providerOptions/providerMetadata cleanly while
 *   keeping all tool calls and results intact.
 */
export function prepareMessagesForProvider(
  messages: ModelMessage[],
  targetProvider: LlmProviderName,
): ModelMessage[] {
  if (targetProvider === 'groq') {
    const out: ModelMessage[] = [];
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        out.push(msg);
        continue;
      }
      if (!Array.isArray(msg.content)) {
        out.push(msg);
        continue;
      }
      if (msg.role === 'assistant') {
        const cleanedParts = (msg.content as unknown as AnyPart[])
          .filter((part) => !(part.type === 'reasoning' && typeof part.text === 'string' && !part.text.trim()))
          .map(stripGoogleMetadataFromPart);
        if (cleanedParts.length > 0) {
          out.push({ ...msg, content: cleanedParts } as ModelMessage);
        }
      } else if (msg.role === 'tool') {
        const cleanedParts = (msg.content as unknown as AnyPart[]).map(stripGoogleMetadataFromPart);
        out.push({ ...msg, content: cleanedParts } as ModelMessage);
      } else {
        out.push(msg);
      }
    }
    return out;
  }

  // targetProvider === 'gemini'
  const out: ModelMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role !== 'assistant' || !Array.isArray(msg.content)) {
      out.push(msg);
      continue;
    }

    const parts = msg.content as unknown as AnyPart[];
    const toolCallParts = parts.filter((p) => p.type === 'tool-call');

    if (toolCallParts.length === 0) {
      const normalized = parts.map(ensureGoogleProviderOptionsOnPart);
      out.push({ ...msg, content: normalized } as ModelMessage);
      continue;
    }

    // In Gemini 3 responses, the first standard functionCall carries thoughtSignature
    // (parallel calls in the same response may legitimately omit it).
    const hasSignedToolCall = toolCallParts.some((p) => getRealThoughtSignature(p) !== null);
    if (hasSignedToolCall) {
      const normalized = parts.map(ensureGoogleProviderOptionsOnPart);
      out.push({ ...msg, content: normalized } as ModelMessage);
      continue;
    }

    // Unsigned tool-call turn (e.g. produced by Groq fallback): collect paired tool
    // messages immediately following it and collapse cleanly into text context.
    const pairedTools: ModelMessage[] = [];
    while (i + 1 < messages.length && messages[i + 1]?.role === 'tool') {
      pairedTools.push(messages[i + 1]!);
      i++;
    }
    out.push(collapseUnsignedToolTurn(parts, pairedTools));
  }

  return out;
}

/**
 * Safely clones responseMessages from AI SDK v6 for persistence inside ChatMessage.toolTrace.
 */
export function serializeResponseMessages(messages: ModelMessage[]): unknown[] {
  return JSON.parse(JSON.stringify(messages)) as unknown[];
}

export interface StoredDbChatMessage {
  role: string;
  content: string;
  toolTrace?: unknown;
}

/**
 * Reconstructs ModelMessage history from DB rows, preserving stored
 * responseMessages (with providerOptions/thoughtSignature) verbatim.
 */
export function reconstructHistoryFromDbMessages(
  rows: StoredDbChatMessage[],
): ModelMessage[] {
  const history: ModelMessage[] = [];

  for (const row of rows) {
    if (row.role === 'user') {
      history.push({ role: 'user', content: row.content });
      continue;
    }

    if (row.role !== 'assistant') {
      continue;
    }

    const trace = isPlainObject(row.toolTrace) ? row.toolTrace : null;
    const stored = trace && Array.isArray(trace.responseMessages) ? trace.responseMessages : null;

    if (stored && stored.length > 0) {
      for (const m of stored) {
        if (isPlainObject(m) && (m.role === 'assistant' || m.role === 'tool')) {
          history.push(m as unknown as ModelMessage);
        }
      }
      continue;
    }

    history.push({ role: 'assistant', content: row.content });
  }

  return history;
}

