import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ALLERGENS, CITY_COORDS, DIETS } from '../../shared/constants.js';
import { generateMcpToken, hashMcpToken } from '../utils/tokens.js';

const EvalTokenBodySchema = z.object({
  diet: z.enum(DIETS),
  allergens: z
    .array(z.string().trim().toLowerCase())
    .default([])
    .pipe(z.array(z.enum(ALLERGENS))),
  city: z.string().trim().min(1).max(64),
  budget: z.number().int().positive().max(100_000).optional(),
});

function canonicalizeCity(raw: string): { city: string; lat: number; lng: number } {
  const lower = raw.trim().toLowerCase();
  const alias: Record<string, string> = {
    bangalore: 'Bengaluru',
    bengaluru: 'Bengaluru',
    mumbai: 'Mumbai',
    bombay: 'Mumbai',
    delhi: 'Delhi',
    'new delhi': 'Delhi',
    hyderabad: 'Hyderabad',
    pune: 'Pune',
    chennai: 'Chennai',
    madras: 'Chennai',
  };
  const city = alias[lower] ?? raw.trim();
  const coords = CITY_COORDS[city] ?? CITY_COORDS.Bengaluru;
  return { city, lat: coords.lat, lng: coords.lng };
}

export function createEvalRouter(
  prisma: PrismaClient,
  options?: { maxPerMinute?: number },
): Router {
  const router = Router();

  // Light rate limit to protect against abuse without blocking automated test runs
  const limiter = rateLimit({
    windowMs: 60_000,
    max: options?.maxPerMinute ?? 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many eval token requests. Please try again shortly.',
      },
    },
  });

  router.post('/token', limiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = EvalTokenBodySchema.parse(req.body);
      const { city, lat, lng } = canonicalizeCity(input.city);
      const randomSuffix = crypto.randomBytes(12).toString('hex');
      const randomSecret = crypto.randomBytes(24).toString('base64url');
      const passwordHash = await bcrypt.hash(randomSecret, 6);
      const mcpToken = generateMcpToken();

      await prisma.user.create({
        data: {
          email: `eval-${randomSuffix}@twiggy.local`,
          passwordHash,
          name: `Eval User (${input.diet})`,
          address: `Eval Address, ${city}`,
          city,
          lat,
          lng,
          diet: input.diet,
          allergens: [...new Set(input.allergens)],
          defaultBudget: input.budget ?? null,
          mcpTokenHash: hashMcpToken(mcpToken),
          mcpTokenCreatedAt: new Date(),
          isEvalUser: true,
        },
      });

      // Exact contract: returns { "token": "..." }
      res.status(200).json({ token: mcpToken });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

