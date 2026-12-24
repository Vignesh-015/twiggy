import { describe, expect, it } from 'vitest';
import {
  computeInitialNextStatusAt,
  computeSimulatedProgression,
  isOrderCancellable,
} from '../../src/server/services/order-simulator.js';

describe('persisted order status simulator', () => {
  it('advances through all statuses including multi-step catch-up after restart', () => {
    const t0 = new Date('2026-12-24T06:30:00.000Z');
    const initial = {
      status: 'PLACED' as const,
      statusUpdatedAt: t0,
      nextStatusAt: computeInitialNextStatusAt(t0),
    };

    // After 10s -> still PLACED
    expect(computeSimulatedProgression(initial, new Date(t0.getTime() + 10_000)).next.status).toBe(
      'PLACED',
    );
    // After 30s -> ACCEPTED
    expect(computeSimulatedProgression(initial, new Date(t0.getTime() + 30_000)).next.status).toBe(
      'ACCEPTED',
    );
    // After 75s (simulated downtime skipping ACCEPTED) -> PREPARING
    expect(computeSimulatedProgression(initial, new Date(t0.getTime() + 75_000)).next.status).toBe(
      'PREPARING',
    );
    // After 135s -> OUT_FOR_DELIVERY
    expect(computeSimulatedProgression(initial, new Date(t0.getTime() + 135_000)).next.status).toBe(
      'OUT_FOR_DELIVERY',
    );
    // After 195s -> DELIVERED with nextStatusAt = null
    const done = computeSimulatedProgression(initial, new Date(t0.getTime() + 195_000)).next;
    expect(done.status).toBe('DELIVERED');
    expect(done.nextStatusAt).toBeNull();
  });

  it('allows cancellation only in PLACED and ACCEPTED', () => {
    expect(isOrderCancellable('PLACED')).toBe(true);
    expect(isOrderCancellable('ACCEPTED')).toBe(true);
    expect(isOrderCancellable('PREPARING')).toBe(false);
    expect(isOrderCancellable('OUT_FOR_DELIVERY')).toBe(false);
    expect(isOrderCancellable('DELIVERED')).toBe(false);
    expect(isOrderCancellable('CANCELLED')).toBe(false);
  });
});

