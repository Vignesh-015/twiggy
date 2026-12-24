import crypto from 'node:crypto';

const MCP_TOKEN_PREFIX = 'tg_mcp_';

/**
 * Generates a cryptographically strong opaque bearer token for MCP auth.
 * Only its SHA-256 hash should ever be persisted in the database.
 */
export function generateMcpToken(): string {
  const raw = crypto.randomBytes(32).toString('base64url');
  return `${MCP_TOKEN_PREFIX}${raw}`;
}

export function hashMcpToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isPlausibleMcpToken(token: string): boolean {
  return token.startsWith(MCP_TOKEN_PREFIX) && token.length >= 40;
}

