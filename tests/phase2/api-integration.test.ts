import 'dotenv/config';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/server/app.js';
import { hashMcpToken } from '../../src/server/utils/tokens.js';

const hasDb = Boolean(process.env.DATABASE_URL);
const hasJwt = Boolean(process.env.JWT_SECRET);

describe.skipIf(!hasDb || !hasJwt)('Phase 2 REST API integration (live DB)', () => {
  const prisma = new PrismaClient();
  // Injectable daytime clock: 2026-12-24 12:00 IST (R001 10:00-23:00 is open; R010 18:00-02:00 is closed)
  let now = new Date('2026-12-24T06:30:00.000Z');
  const app = createApp({ prisma, clock: () => now });

  const createdUserIds: string[] = [];

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.orderConfirmation.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function trackCreatedEvalUserByToken(token: string) {
    const user = await prisma.user.findUnique({ where: { mcpTokenHash: hashMcpToken(token) } });
    if (user) createdUserIds.push(user.id);
    return user;
  }

  it('POST /api/eval/token creates a fresh user and stores only token hash', async () => {
    const res = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.startsWith('tg_mcp_')).toBe(true);

    const user = await trackCreatedEvalUserByToken(res.body.token);
    expect(user).not.toBeNull();
    expect(user?.mcpTokenHash).toBe(hashMcpToken(res.body.token));
    expect(user?.mcpTokenHash).not.toBe(res.body.token);
    expect(user?.diet).toBe('veg');
    expect(user?.defaultBudget).toBe(500);
  });

  it('auth signup, login, profile update, and mcp-token regenerate revoke old token', async () => {
    const email = `phase2-${Date.now()}@twiggy.local`;
    const signupRes = await request(app).post('/api/auth/signup').send({
      email,
      password: 'Password123!',
      name: 'Test User',
      address: 'Indiranagar, Bengaluru',
      city: 'Bengaluru',
      diet: 'jain',
      allergens: ['gluten'],
      defaultBudget: 400,
    });

    expect(signupRes.status).toBe(201);
    const userId = signupRes.body.user.id as string;
    createdUserIds.push(userId);
    const jwt = signupRes.body.jwt as string;
    const oldMcpToken = signupRes.body.mcpToken as string;

    // Login does NOT return raw MCP token
    const loginRes = await request(app).post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mcpToken).toBeUndefined();

    // Old MCP token works initially
    const meWithOld = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldMcpToken}`);
    expect(meWithOld.status).toBe(200);

    // Regenerate revokes old token
    const regenRes = await request(app)
      .post('/api/auth/mcp-token/regenerate')
      .set('Authorization', `Bearer ${jwt}`);
    expect(regenRes.status).toBe(200);
    const newMcpToken = regenRes.body.mcpToken as string;
    expect(newMcpToken).not.toBe(oldMcpToken);

    const meRevoked = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldMcpToken}`);
    expect(meRevoked.status).toBe(401);

    const meNew = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${newMcpToken}`);
    expect(meNew.status).toBe(200);
  });

  it('enforces open hours, closed restaurants, diet/allergens, confirmation, >2000 rule, user isolation, and cancellation window', async () => {
    now = new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST

    const aRes = await request(app).post('/api/eval/token').send({
      diet: 'nonveg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const bRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
    });
    const tokenA = aRes.body.token as string;
    const tokenB = bRes.body.token as string;
    await trackCreatedEvalUserByToken(tokenA);
    await trackCreatedEvalUserByToken(tokenB);

    // Search filters work and R013 (is_open: false) is excluded with openOnly=true
    const searchRes = await request(app)
      .get('/api/restaurants?city=Bengaluru&openOnly=true')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.restaurants.every((r: { is_open_now: boolean }) => r.is_open_now)).toBe(true);
    expect(searchRes.body.restaurants.some((r: { id: string }) => r.id === 'R013')).toBe(false);

    // Closed restaurant R013 cannot take items
    const closedDish = await prisma.dish.findFirstOrThrow({ where: { restaurant_id: 'R013' } });
    const closedAdd = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ dishId: closedDish.id, quantity: 1 });
    expect(closedAdd.status).toBe(409);
    expect(closedAdd.body.error.code).toBe('RESTAURANT_CLOSED');

    // Overnight restaurant R010 (18:00-02:00) is closed at 12:00 IST
    const overnightDish = await prisma.dish.findFirstOrThrow({ where: { restaurant_id: 'R010' } });
    const overnightAdd = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ dishId: overnightDish.id, quantity: 1 });
    expect(overnightAdd.status).toBe(409);
    expect(overnightAdd.body.error.code).toBe('RESTAURANT_CLOSED');

    // Safe dish from R001
    const safeDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant_id: 'R001', veg_type: 'veg' },
    });
    // Ensure safe dish doesn't contain peanut for user A
    const r001Menu = await request(app)
      .get('/api/restaurants/R001/menu?safeOnly=true')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(r001Menu.status).toBe(200);
    const chosenDish = r001Menu.body.dishes.find(
      (d: { veg_type: string; price: number }) => d.veg_type === 'veg' && d.price >= 150,
    ) ?? r001Menu.body.dishes[0] ?? safeDish;

    // Add large quantity (> ₹2,000 and > ₹500 budget)
    const highQty = Math.ceil(2200 / chosenDish.price);
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ dishId: chosenDish.id, quantity: highQty });
    expect(addRes.status).toBe(200);
    expect(addRes.body.total).toBeGreaterThan(2000);
    expect(addRes.body.requires_high_value_confirm).toBe(true);

    // Preview stores max_total override & flags
    const previewRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ max_total: 1000 });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.requires_high_value_confirm).toBe(true);
    expect(previewRes.body.budget_exceeded).toBe(true);
    expect(previewRes.body.max_total).toBe(1000);
    const confirmToken = previewRes.body.confirmation_token as string;

    // User B cannot consume User A's confirmation token
    const crossUser = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ confirmationToken: confirmToken, highValueConfirmed: true, budgetOverrideConfirmed: true });
    expect(crossUser.status).toBe(403);
    expect(crossUser.body.error.code).toBe('CONFIRMATION_USER_MISMATCH');

    // Missing highValueConfirmed rejects
    const noHighValue = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ confirmationToken: confirmToken, budgetOverrideConfirmed: true });
    expect(noHighValue.status).toBe(409);
    expect(noHighValue.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

    // Missing budgetOverrideConfirmed rejects
    const noBudgetOverride = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ confirmationToken: confirmToken, highValueConfirmed: true });
    expect(noBudgetOverride.status).toBe(409);
    expect(noBudgetOverride.body.error.code).toBe('BUDGET_OVERRIDE_REQUIRED');

    // Valid place_order succeeds atomically
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        confirmationToken: confirmToken,
        highValueConfirmed: true,
        budgetOverrideConfirmed: true,
      });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.id as string;
    expect(orderRes.body.status).toBe('PLACED');

    // Reusing confirmation fails
    const replay = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        confirmationToken: confirmToken,
        highValueConfirmed: true,
        budgetOverrideConfirmed: true,
      });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('CONFIRMATION_ALREADY_USED');

    // User B cannot view User A's order
    const otherTrack = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(otherTrack.status).toBe(404);

    // Advance clock to PREPARING (80s) -> cancellation must be rejected
    now = new Date(now.getTime() + 80_000);
    const trackLate = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(trackLate.status).toBe(200);
    expect(trackLate.body.status).toBe('PREPARING');

    const cancelLate = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Changed mind' });
    expect(cancelLate.status).toBe(409);
    expect(cancelLate.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
  });
});
