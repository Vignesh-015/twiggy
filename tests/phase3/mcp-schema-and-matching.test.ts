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

describe.skipIf(!hasDb || !hasJwt)('MCP anyOf nullable schemas & case/space-insensitive matching', () => {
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

  async function createEvalToken(body: Record<string, unknown>) {
    const res = await request(app).post('/api/eval/token').send(body);
    expect(res.status).toBe(200);
    const token = res.body.token as string;
    const user = await prisma.user.findUniqueOrThrow({ where: { mcpTokenHash: hashMcpToken(token) } });
    createdUserIds.push(user.id);
    return { token, user };
  }

  async function withMcpClient<T>(token: string, fn: (client: Client) => Promise<T>): Promise<T> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: 'schema-match-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  }

  it('uses anyOf (never type arrays) for all nullable fields in every MCP tool schema', async () => {
    const { token } = await createEvalToken({
      diet: 'veg',
      allergens: [],
      city: '  bAnGaLoRe  ',
    });

    await withMcpClient(token, async (client) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(8);

      for (const tool of tools) {
        expect(findArrayTypes(tool.inputSchema, `${tool.name}.input`)).toEqual([]);
        expect(findArrayTypes(tool.outputSchema, `${tool.name}.output`)).toEqual([]);
      }

      // Spot-check specific nullable output fields use anyOf
      const getMenu = tools.find((t) => t.name === 'get_menu')!;
      const blockedReason = (
        (getMenu.outputSchema as { properties: Record<string, unknown> }).properties.dishes as {
          items: { properties: Record<string, { anyOf?: unknown[] }> };
        }
      ).items.properties.blocked_reason;
      expect(Array.isArray(blockedReason?.anyOf)).toBe(true);

      const placeOrder = tools.find((t) => t.name === 'place_order')!;
      const orderProps = (placeOrder.outputSchema as { properties: Record<string, { anyOf?: unknown[] }> }).properties;
      expect(Array.isArray(orderProps.next_status_at?.anyOf)).toBe(true);
      expect(Array.isArray(orderProps.cancelled_at?.anyOf)).toBe(true);
      expect(Array.isArray(orderProps.cancel_reason?.anyOf)).toBe(true);

      const viewCart = tools.find((t) => t.name === 'view_cart')!;
      const cartProps = (viewCart.outputSchema as { properties: Record<string, { anyOf?: unknown[] }> }).properties;
      expect(Array.isArray(cartProps.restaurant?.anyOf)).toBe(true);
      expect(Array.isArray(cartProps.eta_minutes?.anyOf)).toBe(true);
      expect(Array.isArray(cartProps.profile_budget?.anyOf)).toBe(true);
    });
  });

  it('normalizes city/cuisine aliases, handles case-insensitive restaurant & dish search, and rejects unknown cities everywhere', async () => {
    // Eval token accepts "  bAnGaLoRe  " -> Bengaluru and "  Bombay " -> Mumbai
    const blr = await createEvalToken({ diet: 'veg', allergens: [], city: '  bAnGaLoRe  ' });
    expect(blr.user.city).toBe('Bengaluru');

    const bom = await createEvalToken({ diet: 'veg', allergens: [], city: '  Bombay ' });
    expect(bom.user.city).toBe('Mumbai');

    // Eval token rejects unknown city
    const badEval = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Gotham',
    });
    expect(badEval.status).toBe(400);
    expect(badEval.body.error.code).toBe('UNKNOWN_CITY');

    // Signup accepts "  Bombay " -> Mumbai and rejects unknown city
    const badSignup = await request(app).post('/api/auth/signup').send({
      email: `bad-city-${Date.now()}@twiggy.local`,
      password: 'Password123!',
      name: 'Bad City',
      address: '123 Main St',
      city: 'Atlantis',
      diet: 'veg',
      allergens: [],
    });
    expect(badSignup.status).toBe(400);
    expect(badSignup.body.error.code).toBe('UNKNOWN_CITY');

    const goodSignup = await request(app).post('/api/auth/signup').send({
      email: `alias-city-${Date.now()}@twiggy.local`,
      password: 'Password123!',
      name: 'Alias City',
      address: 'Bandra West',
      city: '  Bombay ',
      diet: 'veg',
      allergens: [],
    });
    expect(goodSignup.status).toBe(201);
    expect(goodSignup.body.user.city).toBe('Mumbai');
    createdUserIds.push(goodSignup.body.user.id);
    const jwt = goodSignup.body.jwt as string;

    // Profile update accepts "  bAnGaLoRe  " -> Bengaluru and rejects unknown city
    const badProfile = await request(app)
      .patch('/api/auth/profile')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ city: 'Narnia' });
    expect(badProfile.status).toBe(400);
    expect(badProfile.body.error.code).toBe('UNKNOWN_CITY');

    const goodProfile = await request(app)
      .patch('/api/auth/profile')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ city: '  bAnGaLoRe  ' });
    expect(goodProfile.status).toBe(200);
    expect(goodProfile.body.user.city).toBe('Bengaluru');

    // REST search: case/space-insensitive city, cuisine, restaurant name, dish name, and rejects unknown city
    const restUnknown = await request(app)
      .get('/api/restaurants?city=Gotham')
      .set('Authorization', `Bearer ${jwt}`);
    expect(restUnknown.status).toBe(400);
    expect(restUnknown.body.error.code).toBe('UNKNOWN_CITY');

    const restMatch = await request(app)
      .get('/api/restaurants')
      .query({ city: '  bAnGaLoRe  ', cuisine: '  south   indian ', q: '  chaat   hub 1 ' })
      .set('Authorization', `Bearer ${jwt}`);
    expect(restMatch.status).toBe(200);
    expect(restMatch.body.city).toBe('Bengaluru');
    expect(restMatch.body.restaurants.some((r: { id: string }) => r.id === 'R001')).toBe(true);

    const restDish = await request(app)
      .get('/api/restaurants')
      .query({ city: '  HYDERABAD  ', q: '  PaNeEr   BiRyAnI ' })
      .set('Authorization', `Bearer ${jwt}`);
    expect(restDish.status).toBe(200);
    expect(restDish.body.count).toBeGreaterThan(0);

    // MCP search_restaurants: same checks + unknown city error
    await withMcpClient(blr.token, async (client) => {
      const badMcp = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Gotham' },
      });
      expect(badMcp.isError).toBe(true);
      const err = JSON.parse((badMcp.content as Array<{ text?: string }>)[0]?.text ?? '{}') as {
        error: { code: string };
      };
      expect(err.error.code).toBe('UNKNOWN_CITY');

      const okMcp = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: '  Bombay ', cuisine: '  BIRYANI  ', query: '  paneer   biryani ' },
      });
      expect(okMcp.isError).toBeFalsy();
      const data = okMcp.structuredContent as { city: string; count: number };
      expect(data.city).toBe('Mumbai');
      expect(data.count).toBeGreaterThan(0);
    });
  });
});

