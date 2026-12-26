import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Clock } from '../../shared/time.js';
import { createRequireAuth } from '../middleware/auth.js';
import {
  cancelOrder,
  listUserOrders,
  placeOrder,
  previewOrder,
  resolveConfirmationId,
  trackOrder,
} from '../services/commerce.js';
import { AppError } from '../utils/errors.js';

const PreviewOrderSchema = z.object({
  max_total: z.number().int().positive().max(1_000_000).optional(),
});

const PlaceOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1).max(128).optional(),
  confirmation_token: z.string().trim().min(1).max(128).optional(),
  confirmationToken: z.string().trim().min(1).max(128).optional(),
  confirmationId: z.string().trim().min(1).max(128).optional(),
  highValueConfirmed: z.boolean().optional(),
  budgetOverrideConfirmed: z.boolean().optional(),
});

const CancelOrderSchema = z.object({
  reason: z.string().trim().max(255).optional(),
});

export function createOrdersRouter(prisma: PrismaClient, clock?: Clock): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);
  const deps = { prisma, clock };

  router.post('/preview', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = PreviewOrderSchema.parse(req.body ?? {});
      const preview = await previewOrder(deps, req.user!, input);
      res.status(200).json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = PlaceOrderSchema.parse(req.body);
      // Web JWT sessions must NOT self-assert highValueConfirmed or budgetOverrideConfirmed.
      // Only external MCP bearer tokens (tg_mcp_*) may supply those optional flags.
      if (
        req.authType === 'jwt' &&
        (input.highValueConfirmed !== undefined || input.budgetOverrideConfirmed !== undefined)
      ) {
        throw new AppError(
          403,
          'OVERRIDE_NOT_ALLOWED_ON_JWT',
          'highValueConfirmed and budgetOverrideConfirmed are not allowed with a web JWT. Confirm orders through Genie chat or use an MCP bearer token.',
        );
      }
      const resolvedConfirmationId = resolveConfirmationId([
        input.confirmation_id,
        input.confirmationId,
        input.confirmation_token,
        input.confirmationToken,
      ]);
      const order = await placeOrder(deps, req.user!, {
        confirmationId: resolvedConfirmationId,
        highValueConfirmed: input.highValueConfirmed,
        budgetOverrideConfirmed: input.budgetOverrideConfirmed,
      });
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await listUserOrders(deps, req.user!.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const order = await trackOrder(deps, req.user!.id, String(req.params.id));
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/cancel',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = CancelOrderSchema.parse(req.body ?? {});
        const order = await cancelOrder(
          deps,
          req.user!.id,
          String(req.params.id),
          input.reason,
        );
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  // SSE stream for live order status updates (persisted in DB so restarts resume seamlessly)
  router.get(
    '/:id/stream',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const orderId = String(req.params.id);
        const userId = req.user!.id;
        // Validate ownership and existence before upgrading to SSE
        let current = await trackOrder(deps, userId, orderId);

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();

        let lastStatus = '';
        let closed = false;

        const sendEvent = (event: string, data: unknown) => {
          if (closed) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        sendEvent('order_status', current);
        lastStatus = current.status;

        if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
          sendEvent('done', { status: current.status });
          res.end();
          return;
        }

        const interval = setInterval(async () => {
          if (closed) {
            clearInterval(interval);
            return;
          }
          try {
            current = await trackOrder(deps, userId, orderId);
            if (current.status !== lastStatus) {
              lastStatus = current.status;
              sendEvent('order_status', current);
            } else {
              res.write(': heartbeat\n\n');
            }
            if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
              sendEvent('done', { status: current.status });
              closed = true;
              clearInterval(interval);
              res.end();
            }
          } catch {
            closed = true;
            clearInterval(interval);
            res.end();
          }
        }, 3000);

        req.on('close', () => {
          closed = true;
          clearInterval(interval);
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

