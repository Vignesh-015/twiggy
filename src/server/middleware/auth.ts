import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { PrismaClient } from '@prisma/client';
import { requireEnv } from '../env.js';
import type { AuthUserContext } from '../services/commerce.js';
import { AppError } from '../utils/errors.js';
import { hashMcpToken } from '../utils/tokens.js';

export interface JwtPayload {
  sub: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUserContext;
      authType?: 'jwt' | 'mcp';
    }
  }
}

export function signUserJwt(user: { id: string; email: string }): string {
  const secret = requireEnv('JWT_SECRET');
  return jwt.sign({ sub: user.id, email: user.email } satisfies JwtPayload, secret, {
    expiresIn: '7d',
  });
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function toPublicUser(user: {
  id: string;
  email: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  city: string;
  diet: AuthUserContext['diet'];
  allergens: unknown;
  defaultBudget: number | null;
  mcpTokenHash: string | null;
  mcpTokenCreatedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    address: user.address,
    lat: user.lat,
    lng: user.lng,
    city: user.city,
    diet: user.diet,
    allergens: Array.isArray(user.allergens) ? user.allergens : [],
    defaultBudget: user.defaultBudget,
    hasMcpToken: Boolean(user.mcpTokenHash),
    mcpTokenCreatedAt: user.mcpTokenCreatedAt ? user.mcpTokenCreatedAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
  };
}

/**
 * Resolves a user from an opaque MCP bearer token (stored as SHA-256 hash only).
 */
export async function resolveUserByMcpToken(
  prisma: PrismaClient,
  rawToken: string,
): Promise<AuthUserContext | null> {
  const tokenHash = hashMcpToken(rawToken);
  const user = await prisma.user.findUnique({
    where: { mcpTokenHash: tokenHash },
    select: {
      id: true,
      email: true,
      name: true,
      address: true,
      lat: true,
      lng: true,
      city: true,
      diet: true,
      allergens: true,
      defaultBudget: true,
    },
  });
  return user;
}

export function createRequireAuth(prisma: PrismaClient) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        next(new AppError(401, 'UNAUTHORIZED', 'Missing Bearer token.'));
        return;
      }

      // Accept either a user JWT (web app) or an opaque MCP bearer token (API clients)
      if (token.startsWith('tg_mcp_')) {
        const mcpUser = await resolveUserByMcpToken(prisma, token);
        if (!mcpUser) {
          next(new AppError(401, 'UNAUTHORIZED', 'Invalid MCP bearer token.'));
          return;
        }
        req.user = mcpUser;
        req.authType = 'mcp';
        next();
        return;
      }

      const secret = requireEnv('JWT_SECRET');
      const decoded = jwt.verify(token, secret) as JwtPayload;
      if (!decoded?.sub) {
        next(new AppError(401, 'UNAUTHORIZED', 'Invalid authentication token.'));
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: {
          id: true,
          email: true,
          name: true,
          address: true,
          lat: true,
          lng: true,
          city: true,
          diet: true,
          allergens: true,
          defaultBudget: true,
        },
      });

      if (!user) {
        next(new AppError(401, 'UNAUTHORIZED', 'User account not found.'));
        return;
      }

      req.user = user;
      req.authType = 'jwt';
      next();
    } catch {
      next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token.'));
    }
  };
}

