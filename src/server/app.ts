import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import { checkDatabaseConnection, prisma as defaultPrisma } from './db.js';
import { createMcpRouter } from './mcp/router.js';
import { createAuthRouter } from './routes/auth.js';
import { createCartRouter } from './routes/cart.js';
import { createChatRouter } from './routes/chat.js';
import { createEvalRouter } from './routes/eval.js';
import { createOrdersRouter } from './routes/orders.js';
import { createRestaurantsRouter } from './routes/restaurants.js';
import { isAppError } from './utils/errors.js';
import { systemClock, type Clock } from '../shared/time.js';

export interface AppDependencies {
  prisma?: PrismaClient;
  checkDb?: () => Promise<boolean>;
  clock?: Clock;
  staticDir?: string;
  mcpUrl?: string;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// In build output: dist/server/server/app.js -> ../../client = dist/client
// In dev (tsx): src/server/app.ts -> ../../dist/client
const defaultStaticDir = fs.existsSync(path.resolve(currentDir, '../../client/index.html'))
  ? path.resolve(currentDir, '../../client')
  : path.resolve(currentDir, '../../dist/client');

export function createApp(deps: AppDependencies = {}): Express {
  const app = express();
  const db = deps.prisma ?? defaultPrisma;
  const checkDb = deps.checkDb ?? checkDatabaseConnection;
  const clock = deps.clock ?? systemClock;
  const staticDir = deps.staticDir ?? defaultStaticDir;

  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', async (_req: Request, res: Response) => {
    const dbOk = await checkDb();
    const status = dbOk ? 'ok' : 'degraded';
    res.status(dbOk ? 200 : 503).json({
      status,
      service: 'twiggy-genie',
      db: dbOk ? 'connected' : 'unreachable',
      timestamp: clock().toISOString(),
    });
  });

  // MCP Streamable HTTP server (per-user bearer auth, stateless per request)
  app.use('/mcp', createMcpRouter(db, clock));

  // REST API routes
  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/eval', createEvalRouter(db));
  app.use('/api/restaurants', createRestaurantsRouter(db, clock));
  app.use('/api/cart', createCartRouter(db, clock));
  app.use('/api/chat', createChatRouter(db, { clock, mcpUrl: deps.mcpUrl }));
  app.use('/api/orders', createOrdersRouter(db, clock));

  // Unknown API routes always return JSON 404 rather than SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } });
  });

  // Serve built React app in production (or whenever dist/client exists)
  const indexHtmlPath = path.join(staticDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(staticDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(indexHtmlPath);
    });
  }

  // Centralized error handler (never leaks stack traces or secrets)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed.',
          details: err.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        },
      });
      return;
    }

    if (isAppError(err)) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    console.error('Unhandled server error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  });

  return app;
}
