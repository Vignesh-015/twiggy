import crypto from 'node:crypto';
import type { Allergen, Diet } from '../../shared/constants.js';

export interface SessionConstraintGrant {
  userId: string;
  sessionId: string;
  diet: Diet | null;
  allergens: Allergen[];
  expiresAtMs: number;
}

/**
 * Header used ONLY internally by the in-process Genie Agent when calling /mcp.
 * Values are 256-bit random one-turn nonces registered in memory for the duration
 * of a single agent turn. External MCP clients cannot guess or forge them, and
 * registered grants can ONLY tighten a user's profile (never loosen it).
 */
export const INTERNAL_CONSTRAINT_GRANT_HEADER = 'x-twiggy-internal-grant';

const activeGrants = new Map<string, SessionConstraintGrant>();
const DEFAULT_TTL_MS = 5 * 60_000;

export function registerSessionConstraintGrant(input: {
  userId: string;
  sessionId: string;
  diet: Diet | null;
  allergens: Allergen[];
  ttlMs?: number;
}): string {
  const token = crypto.randomBytes(32).toString('base64url');
  activeGrants.set(token, {
    userId: input.userId,
    sessionId: input.sessionId,
    diet: input.diet,
    allergens: [...input.allergens],
    expiresAtMs: Date.now() + (input.ttlMs ?? DEFAULT_TTL_MS),
  });
  return token;
}

export function resolveSessionConstraintGrant(
  token: string | undefined | null,
  authenticatedUserId: string,
): SessionConstraintGrant | null {
  if (!token || token.length < 32) return null;
  const grant = activeGrants.get(token);
  if (!grant) return null;
  if (Date.now() > grant.expiresAtMs) {
    activeGrants.delete(token);
    return null;
  }
  if (grant.userId !== authenticatedUserId) {
    return null;
  }
  return grant;
}

export function revokeSessionConstraintGrant(token: string): void {
  activeGrants.delete(token);
}

