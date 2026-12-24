import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { VEG_TYPES } from '../../shared/constants.js';
import type { Clock } from '../../shared/time.js';
import { createRequireAuth } from '../middleware/auth.js';
import {
  getRecommendedDishes,
  getRestaurantMenu,
  searchRestaurants,
} from '../services/commerce.js';

const SearchQuerySchema = z.object({
  city: z.string().trim().min(1).max(64).optional(),
  cuisine: z.string().trim().min(1).max(64).optional(),
  q: z.string().trim().max(100).optional(),
  veg: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  maxPrice: z.coerce.number().int().positive().max(10_000).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxEta: z.coerce.number().int().positive().max(240).optional(),
  openOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const MenuQuerySchema = z.object({
  safeOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  vegType: z.enum(VEG_TYPES).optional(),
  jainFriendly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  maxPrice: z.coerce.number().int().positive().max(10_000).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  q: z.string().trim().max(100).optional(),
});

export function createRestaurantsRouter(
  prisma: PrismaClient,
  clock?: Clock,
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);
  const deps = { prisma, clock };

  router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = SearchQuerySchema.parse(req.query);
      const result = await searchRestaurants(deps, req.user!, {
        city: q.city,
        cuisine: q.cuisine,
        query: q.q,
        veg: q.veg,
        maxPrice: q.maxPrice,
        minRating: q.minRating,
        maxEtaMinutes: q.maxEta,
        openOnly: q.openOnly,
        limit: q.limit,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/discover/dishes',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const limit = z.coerce.number().int().min(1).max(30).optional().parse(req.query.limit);
        const result = await getRecommendedDishes(deps, req.user!, limit ?? 16);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/:id/menu', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = MenuQuerySchema.parse(req.query);
      const result = await getRestaurantMenu(deps, req.user!, {
        restaurantId: String(req.params.id),
        safeOnly: q.safeOnly,
        vegType: q.vegType,
        jainFriendly: q.jainFriendly,
        maxPrice: q.maxPrice,
        maxSpice: q.maxSpice,
        query: q.q,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await getRestaurantMenu(deps, req.user!, {
        restaurantId: String(req.params.id),
      });
      res.status(200).json(result.restaurant);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

