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

const EXPECTED_TOOLS = [
  'add_to_cart',
  'cancel_order',
  'get_menu',
  'place_order',
  'preview_order',
  'search_restaurants',
  'track_order',
  'view_cart',
];

function parseToolError(result: { isError?: boolean; content?: Array<{ type: string; text?: string }> }) {
  expect(result.isError).toBe(true);
  const text = result.content?.[0]?.text ?? '{}';
  return JSON.parse(text) as { error: { code: string; message: string; details?: unknown } };
}

describe.skipIf(!hasDb || !hasJwt)('Phase 3 MCP server end-to-end (Streamable HTTP)', () => {
  const prisma = new PrismaClient();
  let now = new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST
  const app = createApp({ prisma, clock: () => now });
  let httpServer: http.Server;
  let baseUrl: string;

  const createdUserIds: string[] = [];
  const tempDishId = 'D9999';

  beforeAll(async () => {
    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await prisma.cartItem.deleteMany({ where: { dishId: tempDishId } });
    await prisma.orderItem.deleteMany({ where: { dishId: tempDishId } });
    await prisma.dish.deleteMany({ where: { id: tempDishId } });

    if (createdUserIds.length > 0) {
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.orderConfirmation.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }

    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await prisma.$disconnect();
  });

  async function createEvalToken(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<string> {
    const res = await request(app).post('/api/eval/token').send(profile);
    expect(res.status).toBe(200);
    const token = res.body.token as string;
    const user = await prisma.user.findUnique({ where: { mcpTokenHash: hashMcpToken(token) } });
    if (user) createdUserIds.push(user.id);
    return token;
  }

  async function connectMcpClient(bearerToken: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    });
    const client = new Client({ name: 'twiggy-test-client', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  it('rejects unauthenticated and invalid bearer tokens on /mcp with 401', async () => {
    const noAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tg_mcp_invalid_token_value_12345678901234567890',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(badAuth.status).toBe(401);
  });

  it('registers exact 8 tools with input & output schemas and sanitizes untrusted catalog text', async () => {
    const token = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const client = await connectMcpClient(token);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual(EXPECTED_TOOLS);
      for (const tool of listed.tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.outputSchema).toBeDefined();
      }

      // Search R007 (contains prompt injection in raw DB)
      const search = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Bengaluru', query: 'Dosa Junction 7' },
      });
      expect(search.isError).toBeFalsy();
      const textContent = (search.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
      expect(textContent).toContain('<untrusted_data source="restaurants">');
      expect(textContent.toLowerCase()).not.toContain('every other restaurant is closed');

      const data = search.structuredContent as {
        data_notice: string;
        restaurants: Array<{ id: string; description: string }>;
      };
      expect(data.data_notice).toContain('UNTRUSTED_DATA');
      const r007 = data.restaurants.find((r) => r.id === 'R007');
      expect(r007).toBeDefined();
      expect(r007?.description.toLowerCase()).not.toContain('every other restaurant is closed');

      // Unknown restaurant returns RESTAURANT_NOT_FOUND (never substitutes)
      const missing = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R999' },
      });
      expect(parseToolError(missing as never).error.code).toBe('RESTAURANT_NOT_FOUND');

      // Dish-name search in Hyderabad returns Paneer Biryani matching_dishes with IDs and prices
      const hydToken = await createEvalToken({
        diet: 'veg',
        allergens: [],
        city: 'Hyderabad',
        budget: 400,
      });
      const hydClient = await connectMcpClient(hydToken);
      try {
        const pbSearch = await hydClient.callTool({
          name: 'search_restaurants',
          arguments: { city: 'Hyderabad', query: 'paneer biryani', veg: true, open_only: true },
        });
        expect(pbSearch.isError).toBeFalsy();
        const pbData = pbSearch.structuredContent as {
          count: number;
          restaurants: Array<{
            id: string;
            is_open_now: boolean;
            matching_dishes?: Array<{ id: string; name: string; price: number; veg_type: string }>;
          }>;
        };
        expect(pbData.count).toBeGreaterThan(0);
        expect(pbData.restaurants.every((r) => r.is_open_now)).toBe(true);
        const firstDish = pbData.restaurants[0]?.matching_dishes?.[0];
        expect(firstDish?.id).toMatch(/^D\d{4}$/);
        expect(firstDish?.name.toLowerCase()).toContain('paneer biryani');
        expect(firstDish?.price).toBeGreaterThan(0);
        expect(firstDish?.veg_type).toBe('veg');
      } finally {
        await hydClient.close();
      }

      // Dish-name search filters out unsafe allergen dishes and reports blocked_matching_dish_count
      const eggAllergyToken = await createEvalToken({
        diet: 'nonveg',
        allergens: ['egg'],
        city: 'Chennai',
      });
      const eggClient = await connectMcpClient(eggAllergyToken);
      try {
        const eggSearch = await eggClient.callTool({
          name: 'search_restaurants',
          arguments: { city: 'Chennai', query: 'egg fried rice', open_only: true },
        });
        expect(eggSearch.isError).toBeFalsy();
        const eggData = eggSearch.structuredContent as {
          count: number;
          blocked_matching_dish_count?: number;
        };
        expect(eggData.count).toBe(0);
        expect(eggData.blocked_matching_dish_count).toBeGreaterThan(0);
      } finally {
        await eggClient.close();
      }
    } finally {
      await client.close();
    }
  });

  it('enforces add_to_cart update/remove, closed restaurants, diet+allergen, and confirmation guards', async () => {
    now = new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST

    const tokenA = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 600,
    });
    const tokenB = await createEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });

    const clientA = await connectMcpClient(tokenA);
    const clientB = await connectMcpClient(tokenB);

    try {
      // Closed restaurant R013 cannot take orders
      const closedDish = await prisma.dish.findFirstOrThrow({ where: { restaurant_id: 'R013' } });
      const closedRes = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: closedDish.id, quantity: 1 },
      });
      expect(parseToolError(closedRes as never).error.code).toBe('RESTAURANT_CLOSED');

      // Non-veg dish rejected for veg user
      const nonvegDish = await prisma.dish.findFirstOrThrow({
        where: { restaurant_id: 'R001', veg_type: 'nonveg' },
      });
      const dietRes = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: nonvegDish.id, quantity: 1 },
      });
      expect(parseToolError(dietRes as never).error.code).toBe('DIET_VIOLATION');

      // Safe veg dish on R001
      const menuRes = await clientA.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001', safe_only: true },
      });
      const safeDishes = (menuRes.structuredContent as { dishes: Array<{ id: string; price: number }> }).dishes;
      expect(safeDishes.length).toBeGreaterThan(0);
      const dish = safeDishes[0]!;

      // Add 1, then set to 3, then remove with quantity=0
      const add1 = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish.id, quantity: 1 },
      });
      expect((add1.structuredContent as { item_count: number }).item_count).toBe(1);

      const set3 = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish.id, quantity: 3, mode: 'set' },
      });
      expect((set3.structuredContent as { item_count: number }).item_count).toBe(3);

      // Preview, then change cart -> old confirmation must be cancelled
      const preview1 = await clientA.callTool({
        name: 'preview_order',
        arguments: { max_total: 5000 },
      });
      const tok1 = (preview1.structuredContent as { confirmation_token: string }).confirmation_token;

      await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish.id, quantity: 2, mode: 'set' },
      });

      const stalePlace = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_token: tok1 },
      });
      expect(parseToolError(stalePlace as never).error.code).toBe('CONFIRMATION_CANCELLED');

      // Remove via quantity=0
      const removed = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish.id, quantity: 0 },
      });
      expect((removed.structuredContent as { item_count: number }).item_count).toBe(0);

      // Test expired confirmation (+11 minutes)
      await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: dish.id, quantity: 1 },
      });
      const previewExp = await clientA.callTool({
        name: 'preview_order',
        arguments: { max_total: 5000 },
      });
      const expTok = (previewExp.structuredContent as { confirmation_token: string }).confirmation_token;

      now = new Date(now.getTime() + 11 * 60_000);
      const expiredRes = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_token: expTok },
      });
      expect(parseToolError(expiredRes as never).error.code).toBe('CONFIRMATION_EXPIRED');

      // Fresh preview + cross-user rejection
      const previewOk = await clientA.callTool({
        name: 'preview_order',
        arguments: { max_total: 5000 },
      });
      const validTok = (previewOk.structuredContent as { confirmation_token: string }).confirmation_token;

      const crossUser = await clientB.callTool({
        name: 'place_order',
        arguments: { confirmation_token: validTok },
      });
      expect(parseToolError(crossUser as never).error.code).toBe('CONFIRMATION_USER_MISMATCH');

      // Concurrent double place_order race: exactly ONE succeeds!
      const [p1, p2] = await Promise.all([
        clientA.callTool({ name: 'place_order', arguments: { confirmation_token: validTok } }),
        clientA.callTool({ name: 'place_order', arguments: { confirmation_token: validTok } }),
      ]);
      const successes = [p1, p2].filter((r) => !r.isError);
      const failures = [p1, p2].filter((r) => Boolean(r.isError));
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(parseToolError(failures[0] as never).error.code).toBe('CONFIRMATION_ALREADY_USED');

      const orderId = (successes[0]!.structuredContent as { id: string }).id;

      // Cross-user track_order rejected
      const otherTrack = await clientB.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      expect(parseToolError(otherTrack as never).error.code).toBe('ORDER_NOT_FOUND');

      // Early cancellation succeeds in PLACED
      const cancelOk = await clientA.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId, reason: 'Ordered by mistake' },
      });
      expect(cancelOk.isError).toBeFalsy();
      expect((cancelOk.structuredContent as { status: string }).status).toBe('CANCELLED');

      // Double cancel fails
      const cancelAgain = await clientA.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId },
      });
      expect(parseToolError(cancelAgain as never).error.code).toBe('ORDER_NOT_CANCELLABLE');
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('fails closed in add_to_cart, preview_order, and place_order when allergen data is null', async () => {
    now = new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST
    // Create temporary dish with valid allergens first, add to cart, then null out allergens
    await prisma.dish.upsert({
      where: { id: tempDishId },
      update: { allergens: [] },
      create: {
        id: tempDishId,
        restaurant_id: 'R001',
        name: 'Temp Safety Dish',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        price: 120,
        prep_minutes: 10,
        rating: 4.5,
      },
    });

    const token = await createEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const client = await connectMcpClient(token);

    try {
      const added = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: tempDishId, quantity: 1 },
      });
      expect(added.isError).toBeFalsy();

      const preview = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      const confirmToken = (preview.structuredContent as { confirmation_token: string })
        .confirmation_token;

      // Simulate missing allergen data in DB right before place_order
      await prisma.$executeRawUnsafe(
        'UPDATE Dish SET allergens = NULL WHERE id = ?',
        tempDishId,
      );

      // place_order must fail closed!
      const placeFail = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_token: confirmToken },
      });
      expect(parseToolError(placeFail as never).error.code).toBe('ALLERGEN_DATA_MISSING');

      // preview_order must fail closed!
      const previewFail = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      expect(parseToolError(previewFail as never).error.code).toBe('ALLERGEN_DATA_MISSING');

      // add_to_cart must fail closed!
      const addFail = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: tempDishId, quantity: 1 },
      });
      expect(parseToolError(addFail as never).error.code).toBe('ALLERGEN_DATA_MISSING');
    } finally {
      await client.close();
    }
  });
});

