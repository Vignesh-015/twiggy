import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Clock } from '../../shared/time.js';
import { createRequireAuth } from '../middleware/auth.js';
import { addToCart, clearCart, getCartView } from '../services/commerce.js';

const AddCartItemSchema = z.object({
  dishId: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(0).max(50).default(1),
  mode: z.enum(['add', 'set']).optional(),
  remove: z.boolean().optional(),
  replaceCart: z.boolean().optional(),
});

const PatchCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export function createCartRouter(prisma: PrismaClient, clock?: Clock): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);
  const deps = { prisma, clock };

  router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cart = await getCartView(deps, req.user!);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.post('/items', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = AddCartItemSchema.parse(req.body);
      const cart = await addToCart(deps, req.user!, input);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/items/:dishId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = PatchCartItemSchema.parse(req.body);
        const cart = await addToCart(deps, req.user!, {
          dishId: String(req.params.dishId),
          quantity: input.quantity,
          mode: 'set',
          remove: input.quantity === 0,
        });
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/items/:dishId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cart = await addToCart(deps, req.user!, {
          dishId: String(req.params.dishId),
          quantity: 0,
          remove: true,
        });
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cart = await clearCart(deps, req.user!);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

