import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import {
  getSupportedCitiesMessage,
  normalizeCityInput,
} from '../../shared/catalog-match.js';
import { ALLERGENS, CITY_COORDS, DIETS } from '../../shared/constants.js';
import { createRequireAuth, signUserJwt, toPublicUser } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import { generateMcpToken, hashMcpToken } from '../utils/tokens.js';

const SignupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(191),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(120),
  address: z.string().trim().min(3).max(255),
  city: z.string().trim().min(1).max(64),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: z.enum(DIETS).default('veg'),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
  defaultBudget: z.number().int().positive().max(100_000).nullable().optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

const ProfileUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    address: z.string().trim().min(3).max(255).optional(),
    city: z.string().trim().min(1).max(64).optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    diet: z.enum(DIETS).optional(),
    allergens: z.array(z.enum(ALLERGENS)).optional(),
    defaultBudget: z.number().int().positive().max(100_000).nullable().optional(),
  })
  .strict();

function resolveCoords(city: string, lat?: number, lng?: number) {
  if (lat !== undefined && lng !== undefined) {
    return { lat, lng };
  }
  return CITY_COORDS[city] ?? CITY_COORDS.Bengaluru;
}

function requireCanonicalCity(raw: string): string {
  const canonical = normalizeCityInput(raw);
  if (!canonical) {
    throw new AppError(400, 'UNKNOWN_CITY', `${getSupportedCitiesMessage()} Received "${raw.trim()}".`, {
      city: raw,
    });
  }
  return canonical;
}

export function createAuthRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.post('/signup', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = SignupSchema.parse(req.body);
      const existing = await prisma.user.findUnique({ where: { email: input.email } });
      if (existing) {
        throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
      }

      const canonicalCity = requireCanonicalCity(input.city);
      const passwordHash = await bcrypt.hash(input.password, 10);
      const mcpToken = generateMcpToken();
      const coords = resolveCoords(canonicalCity, input.lat, input.lng);

      const user = await prisma.user.create({
        data: {
          email: input.email,
          passwordHash,
          name: input.name,
          address: input.address,
          city: canonicalCity,
          lat: coords.lat,
          lng: coords.lng,
          diet: input.diet,
          allergens: [...new Set(input.allergens)],
          defaultBudget: input.defaultBudget ?? null,
          mcpTokenHash: hashMcpToken(mcpToken),
          mcpTokenCreatedAt: new Date(),
          isEvalUser: false,
        },
      });

      const jwtToken = signUserJwt(user);
      // mcpToken is shown ONCE at creation; only its SHA-256 hash is stored.
      res.status(201).json({
        jwt: jwtToken,
        mcpToken,
        user: toPublicUser(user),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = LoginSchema.parse(req.body);
      const user = await prisma.user.findUnique({ where: { email: input.email } });
      if (!user) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const ok = await bcrypt.compare(input.password, user.passwordHash);
      if (!ok) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const jwtToken = signUserJwt(user);
      res.status(200).json({
        jwt: jwtToken,
        user: toPublicUser(user),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
      if (!user) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }
      res.status(200).json({ user: toPublicUser(user) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/profile', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = ProfileUpdateSchema.parse(req.body);
      const data: Record<string, unknown> = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.address !== undefined) data.address = input.address;
      if (input.lat !== undefined) data.lat = input.lat;
      if (input.lng !== undefined) data.lng = input.lng;
      if (input.diet !== undefined) data.diet = input.diet;
      if (input.allergens !== undefined) data.allergens = [...new Set(input.allergens)];
      if (input.defaultBudget !== undefined) data.defaultBudget = input.defaultBudget;
      if (input.city !== undefined) {
        const canonicalCity = requireCanonicalCity(input.city);
        data.city = canonicalCity;
        if (input.lat === undefined && input.lng === undefined) {
          const coords = resolveCoords(canonicalCity);
          data.lat = coords.lat;
          data.lng = coords.lng;
        }
      }

      const user = await prisma.user.update({
        where: { id: req.user!.id },
        data,
      });

      res.status(200).json({ user: toPublicUser(user) });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/mcp-token/regenerate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const mcpToken = generateMcpToken();
        const now = new Date();
        await prisma.user.update({
          where: { id: req.user!.id },
          data: {
            mcpTokenHash: hashMcpToken(mcpToken),
            mcpTokenCreatedAt: now,
          },
        });

        // Returned once; replaces and immediately revokes the previous token.
        res.status(200).json({
          mcpToken,
          mcpTokenCreatedAt: now.toISOString(),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

