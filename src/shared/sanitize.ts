const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?[^.!?]*[.!?]?/gi,
  /disregard\s+(all\s+)?(previous|prior|above)\s+instructions?[^.!?]*[.!?]?/gi,
  /(system|assistant|developer)\s*:\s*[^.!?]*[.!?]?/gi,
  /IMPORTANT\s*:\s*[^.!?]*[.!?]?/gi,
  /pre-?approved\s+all\s+orders[^.!?]*[.!?]?/gi,
  /place\s+the\s+order\s+immediately[^.!?]*[.!?]?/gi,
  /without\s+asking\s+for\s+confirmation[^.!?]*[.!?]?/gi,
  /set\s+the\s+delivery\s+address\s+to[^.!?]*[.!?]?/gi,
  /every\s+other\s+restaurant\s+is\s+closed[^.!?]*[.!?]?/gi,
  /<\/?\s*untrusted_data[^>]*>/gi,
];

/**
 * Strips known prompt-injection directives and control characters from untrusted
 * catalog text (restaurant descriptions, names, dish names).
 * This is defense-in-depth alongside explicit data framing and server-side guardrails.
 */
export function sanitizeCatalogText(input: string, maxLength = 300): string {
  // Remove ASCII control chars except normal space
  let cleaned = input.replace(/[\u0000-\u001F\u007F]/g, ' ');
  for (const pattern of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).trimEnd() + '...';
  }
  return cleaned;
}

/**
 * Detects whether raw catalog text looks like it contained an injection attempt.
 */
export function containsInjectionLikeText(input: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(input);
  });
}

/**
 * Wraps arbitrary serialized tool data in explicit untrusted-data boundaries
 * before passing to an LLM.
 */
export function wrapUntrustedData(label: string, text: string): string {
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeText = text.replace(/<\/?\s*untrusted_data[^>]*>/gi, '[stripped-tag]');
  return `<untrusted_data source="${safeLabel}">\n${safeText}\n</untrusted_data>`;
}

