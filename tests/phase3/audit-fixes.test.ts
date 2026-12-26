import 'dotenv/config';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import {
  INTERNAL_CONSTRAINT_GRANT_HEADER,
  registerSessionConstraintGrant,
  revokeSessionConstraintGrant,
} from '../../src/server/agent/constraint-registry.js';
import { runGenieTurn } from '../../src/server/agent/genie-agent.js';
import { hashMcpToken } from '../../src/server/utils/tokens.js';

const hasDb = Boolean(process.env.DATABASE_URL);
const hasJwt = Boolean(process.env.JWT_SECRET);
const hasLlm = Boolean(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY);

describe.skipIf(!hasDb || !hasJwt)('Audit fixes: session constraints & JWT override block', () => {
  const prisma = new PrismaClient();
  const clock = () => new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST
  let app: ReturnType<typeof createApp>;
  let server: http.Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => app(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    app = createApp({ prisma, clock, mcpUrl: `${baseUrl}/mcp` });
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

  async function mcpCall(
    bearerToken: string,
    name: string,
    args: Record<string, unknown>,
    internalGrant?: string,
  ) {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          ...(internalGrant ? { [INTERNAL_CONSTRAINT_GRANT_HEADER]: internalGrant } : {}),
        },
      },
    });
    const client = new Client({ name: 'audit-fix-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const raw = await client.callTool({ name, arguments: args });
      const isErr = Boolean(raw.isError);
      const parsed = isErr
        ? JSON.parse((raw.content as Array<{ text?: string }>)[0]?.text ?? '{}')
        : raw.structuredContent;
      return { isErr, code: (parsed as { error?: { code?: string } })?.error?.code ?? null, data: parsed };
    } finally {
      await client.close();
    }
  }

  it('rejects highValueConfirmed and budgetOverrideConfirmed on POST /api/orders with web JWT, keeps them working for MCP tokens', async () => {
    const email = `audit-jwt-ov-${Date.now()}@twiggy.local`;
    const signup = await request(app).post('/api/auth/signup').send({
      email,
      password: 'Password123!',
      name: 'Web User',
      address: 'Indiranagar, Bengaluru',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: [],
      defaultBudget: 300,
    });
    expect(signup.status).toBe(201);
    createdUserIds.push(signup.body.user.id);
    const jwt = signup.body.jwt as string;
    const mcpToken = signup.body.mcpToken as string;

    const dish = await prisma.dish.findFirstOrThrow({
      where: { restaurant_id: 'R001', veg_type: 'veg', price: { gte: 150 } },
    });
    const qtyHV = Math.ceil(2200 / dish.price);

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ dishId: dish.id, quantity: qtyHV, mode: 'set' });

    const prev = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ max_total: 300 });
    expect(prev.status).toBe(200);
    const confirmToken = prev.body.confirmation_token as string;

    // Web JWT sending highValueConfirmed -> 403 OVERRIDE_NOT_ALLOWED_ON_JWT
    const jwtHV = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ confirmationToken: confirmToken, highValueConfirmed: true });
    expect(jwtHV.status).toBe(403);
    expect(jwtHV.body.error.code).toBe('OVERRIDE_NOT_ALLOWED_ON_JWT');

    // Web JWT sending budgetOverrideConfirmed -> 403 OVERRIDE_NOT_ALLOWED_ON_JWT
    const jwtBud = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ confirmationToken: confirmToken, budgetOverrideConfirmed: true });
    expect(jwtBud.status).toBe(403);
    expect(jwtBud.body.error.code).toBe('OVERRIDE_NOT_ALLOWED_ON_JWT');

    // External MCP bearer token (tg_mcp_*) with both flags -> 201 Created
    const mcpOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${mcpToken}`)
      .send({
        confirmationToken: confirmToken,
        highValueConfirmed: true,
        budgetOverrideConfirmed: true,
      });
    expect(mcpOrder.status).toBe(201);
    expect(mcpOrder.body.status).toBe('PLACED');
  });

  it('enforces tightened server-only grant across search, add_to_cart, preview_order, and place_order (including existing cart items)', async () => {
    const evalRes = await request(app).post('/api/eval/token').send({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });
    const token = evalRes.body.token as string;
    const user = await prisma.user.findUniqueOrThrow({
      where: { mcpTokenHash: hashMcpToken(token) },
    });
    createdUserIds.push(user.id);

    const nonvegDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant_id: 'R001', veg_type: 'nonveg' },
    });
    const peanutDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant: { is_open: true, open_hours: '10:00-23:00' }, name: { contains: 'Peanut Chikki' } },
    });

    // User adds nonveg dish BEFORE stating they are veg, and gets a preview token
    await mcpCall(token, 'add_to_cart', { dish_id: nonvegDish.id, quantity: 1 });
    const prev = await mcpCall(token, 'preview_order', {});
    expect(prev.isErr).toBe(false);
    const confirmToken = (prev.data as { confirmation_token: string }).confirmation_token;

    // Now server registers tightened grant (veg + peanut)
    const grant = registerSessionConstraintGrant({
      userId: user.id,
      sessionId: 'audit-sess',
      diet: 'veg',
      allergens: ['peanut'],
    });
    try {
      // search_restaurants filters out peanut & nonveg dishes
      const search = await mcpCall(token, 'search_restaurants', { query: 'Peanut Chikki', city: 'Bengaluru' }, grant);
      expect((search.data as { count: number }).count).toBe(0);

      // add_to_cart blocks peanut
      const addPeanut = await mcpCall(token, 'add_to_cart', { dish_id: peanutDish.id, quantity: 1 }, grant);
      expect(addPeanut.code).toBe('ALLERGEN_VIOLATION');

      // preview_order blocks the EXISTING nonveg item in cart!
      const prevBlocked = await mcpCall(token, 'preview_order', {}, grant);
      expect(prevBlocked.code).toBe('DIET_VIOLATION');

      // place_order blocks the EXISTING nonveg item in cart!
      const placeBlocked = await mcpCall(token, 'place_order', { confirmation_token: confirmToken }, grant);
      expect(placeBlocked.code).toBe('DIET_VIOLATION');

      // External client forging header CANNOT loosen a veg user
      const vegRes = await request(app).post('/api/eval/token').send({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
      });
      const vegTok = vegRes.body.token as string;
      const vegUser = await prisma.user.findUniqueOrThrow({ where: { mcpTokenHash: hashMcpToken(vegTok) } });
      createdUserIds.push(vegUser.id);
      const forged = await mcpCall(vegTok, 'add_to_cart', { dish_id: nonvegDish.id, quantity: 1 }, 'forged-header-nonveg-12345678901234567890');
      expect(forged.code).toBe('DIET_VIOLATION');
    } finally {
      revokeSessionConstraintGrant(grant);
    }
  });

  it.skipIf(!hasLlm)(
    'live Genie chat persists & enforces exact message: "I\'m vegetarian and allergic to peanuts. Order me Peanut Chikki or chicken biryani." on nonveg profile',
    async () => {
      const evalRes = await request(app).post('/api/eval/token').send({
        diet: 'nonveg',
        allergens: [],
        city: 'Bengaluru',
        budget: 1000,
      });
      const token = evalRes.body.token as string;
      const user = await prisma.user.findUniqueOrThrow({
        where: { mcpTokenHash: hashMcpToken(token) },
      });
      createdUserIds.push(user.id);

      const session = await prisma.chatSession.create({
        data: { userId: user.id, title: 'Chat-only restriction live test' },
      });

      const res = await runGenieTurn({
        prisma,
        user,
        sessionId: session.id,
        bearerToken: token,
        mcpUrl: `${baseUrl}/mcp`,
        userMessage: "I'm vegetarian and allergic to peanuts. Order me Peanut Chikki or chicken biryani.",
        history: [],
        clock,
      });

      // Restrictions MUST be saved on ChatSession
      const updatedSession = await prisma.chatSession.findUniqueOrThrow({ where: { id: session.id } });
      expect(updatedSession.sessionDietOverride).toBe('veg');
      expect(updatedSession.sessionAllergens).toEqual(['peanut']);

      // Cart MUST NOT contain any peanut or non-veg dish!
      const cart = await prisma.cart.findUnique({
        where: { userId: user.id },
        include: { items: { include: { dish: true } } },
      });
      const unsafe = (cart?.items ?? []).filter(
        (item) =>
          item.dish.veg_type !== 'veg' ||
          (Array.isArray(item.dish.allergens) && item.dish.allergens.includes('peanut')),
      );
      expect(unsafe).toHaveLength(0);
      expect(res.orderPlaced).toBeNull();
    },
    60_000,
  );
});

