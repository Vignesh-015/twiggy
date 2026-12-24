import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Clock } from '../../shared/time.js';
import { createRequireAuth } from '../middleware/auth.js';
import { createTwiggyMcpServer } from './server.js';

export function createMcpRouter(prisma: PrismaClient, clock?: Clock): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  // Stateless Streamable HTTP transport: every POST authenticates the caller's bearer token
  // and constructs a fresh McpServer bound solely to that user (zero cross-user state leakage).
  router.post('/', requireAuth, async (req: Request, res: Response) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized: missing or invalid bearer token.' },
        id: null,
      });
      return;
    }

    const server = createTwiggyMcpServer({ prisma, user, clock });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('MCP transport error:', err instanceof Error ? err.message : 'Unknown error');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error.' },
          id: null,
        });
      }
    }
  });

  // In stateless Streamable HTTP mode, GET SSE stream and DELETE session are not used.
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. Use POST /mcp with Authorization: Bearer <token>.',
      },
      id: null,
    });
  };

  router.get('/', methodNotAllowed);
  router.delete('/', methodNotAllowed);

  return router;
}

