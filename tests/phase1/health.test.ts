import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';

describe('GET /health', () => {
  it('returns 200 ok when database check passes', async () => {
    const fixed = new Date('2026-12-24T09:00:00.000Z');
    const app = createApp({
      checkDb: async () => true,
      clock: () => fixed,
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      service: 'twiggy-genie',
      db: 'connected',
      timestamp: '2026-12-24T09:00:00.000Z',
    });
  });

  it('returns 503 degraded when database check fails', async () => {
    const app = createApp({
      checkDb: async () => false,
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.db).toBe('unreachable');
  });

  it('returns JSON 404 for unknown /api routes', async () => {
    const app = createApp({ checkDb: async () => true });
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

