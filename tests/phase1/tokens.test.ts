import { describe, expect, it } from 'vitest';
import {
  generateMcpToken,
  hashMcpToken,
  isPlausibleMcpToken,
} from '../../src/server/utils/tokens.js';

describe('opaque MCP token helper', () => {
  it('generates unique opaque tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateMcpToken();
    const t2 = generateMcpToken();

    expect(t1).not.toBe(t2);
    expect(isPlausibleMcpToken(t1)).toBe(true);
    expect(isPlausibleMcpToken('short')).toBe(false);
    expect(hashMcpToken(t1)).toHaveLength(64);
    expect(hashMcpToken(t1)).toBe(hashMcpToken(t1));
    expect(hashMcpToken(t1)).not.toBe(t1);
  });
});

