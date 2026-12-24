import { Router, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Clock } from '../../shared/time.js';
import { runGenieTurn } from '../agent/genie-agent.js';
import { reconstructHistoryFromDbMessages } from '../agent/replay.js';
import { env } from '../env.js';
import { createRequireAuth, extractBearerToken } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

const CreateSessionSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
});

const ChatStreamSchema = z.object({
  sessionId: z.string().trim().min(1).max(64).optional(),
  message: z.string().trim().min(1).max(2000),
});

function buildSessionSummary(session: {
  id: string;
  title: string;
  awaitingFirstConfirm: boolean;
  awaitingHighValueConfirm: boolean;
  firstConfirmDone: boolean;
  highValueConfirmDone: boolean;
  pendingConfirmationToken: string | null;
  pendingMaxTotal: number | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: session.id,
    title: session.title,
    awaitingFirstConfirm: session.awaitingFirstConfirm,
    awaitingHighValueConfirm: session.awaitingHighValueConfirm,
    firstConfirmDone: session.firstConfirmDone,
    highValueConfirmDone: session.highValueConfirmDone,
    hasPendingConfirmation: Boolean(session.pendingConfirmationToken),
    pendingMaxTotal: session.pendingMaxTotal,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
}

/** Strips large provider replay payloads before returning message traces to the browser UI. */
function toPublicToolTrace(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  return {
    tools: Array.isArray(obj.tools) ? obj.tools : [],
    ...(obj.meta ? { meta: obj.meta } : {}),
    ...(obj.previewCard ? { previewCard: obj.previewCard } : {}),
    ...(obj.orderCard ? { orderCard: obj.orderCard } : {}),
  };
}

export function createChatRouter(
  prisma: PrismaClient,
  options?: { clock?: Clock; mcpUrl?: string },
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);
  const mcpUrl = options?.mcpUrl ?? `http://127.0.0.1:${env.PORT}/mcp`;

  router.get('/sessions', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessions = await prisma.chatSession.findMany({
        where: { userId: req.user!.id },
        orderBy: { updatedAt: 'desc' },
        take: 30,
      });
      res.status(200).json({ sessions: sessions.map(buildSessionSummary) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sessions', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = CreateSessionSchema.parse(req.body ?? {});
      const session = await prisma.chatSession.create({
        data: {
          userId: req.user!.id,
          title: input.title ?? 'New order chat',
        },
      });
      res.status(201).json({ session: buildSessionSummary(session), messages: [] });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/sessions/:id',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const session = await prisma.chatSession.findFirst({
          where: { id: String(req.params.id), userId: req.user!.id },
          include: {
            messages: { orderBy: { createdAt: 'asc' }, take: 100 },
          },
        });
        if (!session) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Chat session not found.');
        }

        let pendingPreview: {
          total: number;
          maxTotal: number | null;
          requiresHighValueConfirm: boolean;
          budgetExceeded: boolean;
        } | null = null;

        if (session.pendingConfirmationToken) {
          const conf = await prisma.orderConfirmation.findUnique({
            where: { token: session.pendingConfirmationToken },
          });
          const now = (options?.clock ?? (() => new Date()))();
          if (
            conf &&
            conf.userId === req.user!.id &&
            !conf.usedAt &&
            !conf.cancelledAt &&
            now.getTime() <= conf.expiresAt.getTime()
          ) {
            pendingPreview = {
              total: conf.total,
              maxTotal: conf.maxTotal,
              requiresHighValueConfirm: conf.requiresHighValueConfirm,
              budgetExceeded: conf.budgetExceeded,
            };
          }
        }

        res.status(200).json({
          session: {
            ...buildSessionSummary(session),
            pendingPreview,
          },
          messages: session.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            toolTrace: toPublicToolTrace(m.toolTrace),
            createdAt: m.createdAt.toISOString(),
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/sessions/:id',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const existing = await prisma.chatSession.findFirst({
          where: { id: String(req.params.id), userId: req.user!.id },
        });
        if (!existing) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Chat session not found.');
        }
        await prisma.chatSession.delete({ where: { id: existing.id } });
        res.status(200).json({ deleted: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/stream', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    let headersSent = false;
    try {
      const input = ChatStreamSchema.parse(req.body);
      const bearerToken = extractBearerToken(req);
      if (!bearerToken) {
        throw new AppError(401, 'UNAUTHORIZED', 'Missing bearer token.');
      }

      let session = input.sessionId
        ? await prisma.chatSession.findFirst({
            where: { id: input.sessionId, userId: req.user!.id },
            include: { messages: { orderBy: { createdAt: 'asc' }, take: 30 } },
          })
        : null;

      if (input.sessionId && !session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', 'Chat session not found.');
      }

      if (!session) {
        session = await prisma.chatSession.create({
          data: {
            userId: req.user!.id,
            title: input.message.slice(0, 60),
          },
          include: { messages: { orderBy: { createdAt: 'asc' }, take: 30 } },
        });
      } else if (session.messages.length === 0) {
        await prisma.chatSession.update({
          where: { id: session.id },
          data: { title: input.message.slice(0, 60) },
        });
      }

      // Reconstruct full ModelMessage history preserving providerOptions/thoughtSignature
      const history = reconstructHistoryFromDbMessages(session.messages);

      // Save user message before streaming starts
      await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: 'user',
          content: input.message,
        },
      });

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      headersSent = true;

      const send = (event: string, data: unknown) => {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      send('session', { sessionId: session.id });

      const result = await runGenieTurn({
        prisma,
        user: req.user!,
        sessionId: session.id,
        bearerToken,
        mcpUrl,
        userMessage: input.message,
        history,
        clock: options?.clock,
        onEvent: (evt) => {
          send(evt.type, evt.data);
        },
      });

      // Persist full responseMessages (including thoughtSignature in providerOptions)
      // inside ChatMessage.toolTrace so subsequent turns replay exact signatures to Gemini.
      const savedAssistant = await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: 'assistant',
          content: result.assistantText,
          toolTrace: {
            tools: result.toolTrace,
            meta: result.meta,
            responseMessages: result.responseMessages,
            ...(result.previewCard ? { previewCard: result.previewCard } : {}),
            ...(result.orderPlaced ? { orderCard: result.orderPlaced } : {}),
          } as unknown as object,
        },
      });

      send('done', {
        sessionId: session.id,
        message: {
          id: savedAssistant.id,
          role: 'assistant',
          content: savedAssistant.content,
          toolTrace: toPublicToolTrace(savedAssistant.toolTrace),
          createdAt: savedAssistant.createdAt.toISOString(),
        },
      });
      res.end();
    } catch (err) {
      if (!headersSent) {
        next(err);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Something went wrong while running Genie.';
      res.write(
        `event: error\ndata: ${JSON.stringify({ code: 'AGENT_ERROR', message })}\n\n`,
      );
      res.end();
    }
  });

  return router;
}
