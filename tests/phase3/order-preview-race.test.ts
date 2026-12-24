import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { hashMcpToken } from '../../src/server/utils/tokens.js';

const hasDb = Boolean(process.env.DATABASE_URL);
const hasJwt = Boolean(process.env.JWT_SECRET);

describe.skipIf(!hasDb || !hasJwt)('Regression: preview/cart +/- race & discover dishes API', () => {
  const prisma = new PrismaClient();
  // Daytime IST (12:00) so R108 (10:00-23:00) is open
  const app = createApp({
    prisma,
    clock: () => new Date('2026-12-24T06:30:00.000Z'),
  });

  const createdUserIds: string[] = [];

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.orderConfirmation.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('cancels pending confirmation & resets ChatSession lock when REST +/- mutates cart (₹228 -> ₹456 scenario)', async () => {
    const tokRes = await request(app).post('/api/eval/token').send({
      diet: 'nonveg',
      allergens: [],
      city: 'Chennai',
      budget: 500,
    });
    expect(tokRes.status).toBe(200);
    const token = tokRes.body.token as string;
    const user = await prisma.user.findUniqueOrThrow({
      where: { mcpTokenHash: hashMcpToken(token) },
    });
    createdUserIds.push(user.id);

    // 1. Add 1 x Hyderabadi Chicken Biryani (Large) D2697 (₹228)
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dishId: 'D2697', quantity: 1 });
    expect(addRes.status).toBe(200);
    expect(addRes.body.total).toBe(228);

    // 2. Preview order at ₹228
    const prev1 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({ max_total: 500 });
    expect(prev1.status).toBe(200);
    expect(prev1.body.total).toBe(228);
    expect(prev1.body.items[0].quantity).toBe(1);
    const oldToken = prev1.body.confirmation_token as string;

    // Simulate an active ChatSession locked onto that ₹228 preview
    const session = await prisma.chatSession.create({
      data: {
        userId: user.id,
        title: 'Regression session',
        pendingConfirmationToken: oldToken,
        pendingMaxTotal: 500,
        awaitingFirstConfirm: true,
      },
    });

    // 3. User clicks "+" in the Live Cart panel -> quantity becomes 2 (₹456)
    const patchRes = await request(app)
      .patch('/api/cart/items/D2697')
      .set('Authorization', `Bearer ${token}`)
      .send({ quantity: 2 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.total).toBe(456);

    // Pending ChatSession confirmation MUST be cleared immediately
    const sessionAfterPatch = await prisma.chatSession.findUniqueOrThrow({
      where: { id: session.id },
    });
    expect(sessionAfterPatch.pendingConfirmationToken).toBeNull();
    expect(sessionAfterPatch.awaitingFirstConfirm).toBe(false);

    // Old ₹228 confirmation MUST NOT place the ₹456 cart
    const stalePlace = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmationToken: oldToken });
    expect(stalePlace.status).toBe(409);
    expect(stalePlace.body.error.code).toBe('CONFIRMATION_CANCELLED');

    // 4. Fresh preview at ₹456 -> place_order succeeds with exact ₹456 AND clears cart
    const prev2 = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({ max_total: 500 });
    expect(prev2.status).toBe(200);
    expect(prev2.body.total).toBe(456);
    expect(prev2.body.items[0].quantity).toBe(2);

    const placed = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmationToken: prev2.body.confirmation_token });
    expect(placed.status).toBe(201);
    expect(placed.body.total).toBe(456);
    expect(placed.body.items[0].quantity).toBe(2);

    const cartAfter = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${token}`);
    expect(cartAfter.status).toBe(200);
    expect(cartAfter.body.item_count).toBe(0);
    expect(cartAfter.body.items).toHaveLength(0);
    expect(cartAfter.body.restaurant).toBeNull();
  });

  it('GET /api/restaurants/discover/dishes returns safe dishes filtered by city, diet, and allergens', async () => {
    const tokRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanut', 'dairy'],
      city: 'Bengaluru',
    });
    const token = tokRes.body.token as string;
    const user = await prisma.user.findUniqueOrThrow({
      where: { mcpTokenHash: hashMcpToken(token) },
    });
    createdUserIds.push(user.id);

    const res = await request(app)
      .get('/api/restaurants/discover/dishes?limit=12')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.city).toBe('Bengaluru');
    expect(res.body.dishes.length).toBeGreaterThan(0);

    for (const d of res.body.dishes as Array<{
      dish_id: string;
      city: string;
      veg_type: string;
    }>) {
      expect(d.city).toBe('Bengaluru');
      expect(d.veg_type).toBe('veg');
      const dbDish = await prisma.dish.findUniqueOrThrow({ where: { id: d.dish_id } });
      const allergens = dbDish.allergens as string[];
      expect(allergens).not.toContain('peanut');
      expect(allergens).not.toContain('dairy');
      expect(allergens).not.toContain('egg');
    }
  });
});

