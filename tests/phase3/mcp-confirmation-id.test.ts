import 'dotenv/config';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { hashMcpToken } from '../../src/server/utils/tokens.js';

const hasDb = Boolean(process.env.DATABASE_URL);
const hasJwt = Boolean(process.env.JWT_SECRET);

function findArrayTypes(obj: unknown, path = ''): Array<{ path: string; type: unknown }> {
  const hits: Array<{ path: string; type: unknown }> = [];
  if (!obj || typeof obj !== 'object') return hits;
  const rec = obj as Record<string, unknown>;
  if (Array.isArray(rec.type)) {
    hits.push({ path, type: rec.type });
  }
  for (const [k, v] of Object.entries(rec)) {
    if (v && typeof v === 'object') {
      hits.push(...findArrayTypes(v, `${path}.${k}`));
    }
  }
  return hits;
}

describe.skipIf(!hasDb || !hasJwt)('confirmation_id contract on preview_order & place_order', () => {
  const prisma = new PrismaClient();
  const clock = () => new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST
  const app = createApp({ prisma, clock });
  let server: http.Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.orderConfirmation.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });

  async function createEvalToken() {
    const res = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });
    expect(res.status).toBe(200);
    const token = res.body.token as string;
    const user = await prisma.user.findUniqueOrThrow({ where: { mcpTokenHash: hashMcpToken(token) } });
    createdUserIds.push(user.id);
    return token;
  }

  async function withMcpClient<T>(token: string, fn: (client: Client) => Promise<T>): Promise<T> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: 'confirm-id-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  }

  function parseErrorCode(res: { isError?: boolean; content?: unknown }): string {
    expect(res.isError).toBe(true);
    const text = ((res.content as Array<{ text?: string }>) ?? [])[0]?.text ?? '{}';
    return (JSON.parse(text) as { error: { code: string } }).error.code;
  }

  it('supports confirmation_id and confirmation_token, rejects neither and mismatched values, and emits no schema type arrays', async () => {
    const token = await createEvalToken();
    const dish = await prisma.dish.findFirstOrThrow({
      where: { restaurant_id: 'R001', veg_type: 'veg', price: { lte: 350 } },
    });

    await withMcpClient(token, async (client) => {
      // No tool schema may contain a type array
      const { tools } = await client.listTools();
      for (const tool of tools) {
        expect(findArrayTypes(tool.inputSchema, `${tool.name}.input`)).toEqual([]);
        expect(findArrayTypes(tool.outputSchema, `${tool.name}.output`)).toEqual([]);
      }

      // 1. Neither confirmation_id nor confirmation_token -> CONFIRMATION_MISSING
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dish.id, quantity: 1 } });
      const prev1 = await client.callTool({ name: 'preview_order', arguments: {} });
      const p1 = prev1.structuredContent as { confirmation_id: string; confirmation_token: string };
      expect(p1.confirmation_id).toBeTruthy();
      expect(p1.confirmation_id).toBe(p1.confirmation_token);

      const neither = await client.callTool({ name: 'place_order', arguments: {} });
      expect(parseErrorCode(neither)).toBe('CONFIRMATION_MISSING');

      // 2. Both given with different values -> CONFIRMATION_MISMATCH
      const mismatch = await client.callTool({
        name: 'place_order',
        arguments: {
          confirmation_id: p1.confirmation_id,
          confirmation_token: 'different-confirmation-value',
        },
      });
      expect(parseErrorCode(mismatch)).toBe('CONFIRMATION_MISMATCH');

      // 3. Place with confirmation_id succeeds
      const byId = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: p1.confirmation_id },
      });
      expect(byId.isError).toBeFalsy();
      expect((byId.structuredContent as { status: string }).status).toBe('PLACED');

      // 4. Place with confirmation_token succeeds (backward compatibility)
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dish.id, quantity: 1 } });
      const prev2 = await client.callTool({ name: 'preview_order', arguments: {} });
      const p2 = prev2.structuredContent as { confirmation_id: string; confirmation_token: string };
      expect(p2.confirmation_id).toBe(p2.confirmation_token);

      const byToken = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_token: p2.confirmation_token },
      });
      expect(byToken.isError).toBeFalsy();
      expect((byToken.structuredContent as { status: string }).status).toBe('PLACED');
    });

    // Also verify REST POST /api/orders accepts confirmation_id, rejects neither & mismatch
    const addRest = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dishId: dish.id, quantity: 1 });
    expect(addRest.status).toBe(200);

    const prevRest = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(prevRest.status).toBe(200);
    expect(prevRest.body.confirmation_id).toBe(prevRest.body.confirmation_token);

    const restNeither = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(restNeither.status).toBe(400);
    expect(restNeither.body.error.code).toBe('CONFIRMATION_MISSING');

    const restMismatch = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        confirmation_id: prevRest.body.confirmation_id,
        confirmation_token: 'other-id',
      });
    expect(restMismatch.status).toBe(400);
    expect(restMismatch.body.error.code).toBe('CONFIRMATION_MISMATCH');

    const restOk = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmation_id: prevRest.body.confirmation_id });
    expect(restOk.status).toBe(201);
    expect(restOk.body.status).toBe('PLACED');
  });
});

