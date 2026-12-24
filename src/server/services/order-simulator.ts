import type { PrismaClient } from '@prisma/client';
import { CANCELLABLE_STATUSES, type OrderStatus } from '../../shared/constants.js';
import { systemClock, type Clock } from '../../shared/time.js';

export const STATUS_SEQUENCE: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

// Milliseconds until advancing FROM a given status TO the next status.
// Persisted via `Order.nextStatusAt` in the database so progression survives restarts.
export const STATUS_DURATION_MS: Partial<Record<OrderStatus, number>> = {
  PLACED: 30_000,
  ACCEPTED: 45_000,
  PREPARING: 60_000,
  OUT_FOR_DELIVERY: 60_000,
};

export interface SimulatedOrderState {
  status: OrderStatus;
  statusUpdatedAt: Date;
  nextStatusAt: Date | null;
}

export function getNextOrderStatus(status: OrderStatus): OrderStatus | null {
  const idx = STATUS_SEQUENCE.indexOf(status);
  if (idx === -1 || idx === STATUS_SEQUENCE.length - 1) {
    return null;
  }
  return STATUS_SEQUENCE[idx + 1] ?? null;
}

export function computeInitialNextStatusAt(placedAt: Date): Date {
  const delay = STATUS_DURATION_MS.PLACED ?? 30_000;
  return new Date(placedAt.getTime() + delay);
}

/**
 * Computes any due status transitions for an order using an injectable clock.
 * Handles multi-step catch-up cleanly if the server was offline or restarted.
 */
export function computeSimulatedProgression(
  current: SimulatedOrderState,
  now: Date,
): { changed: boolean; next: SimulatedOrderState } {
  if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
    return {
      changed: current.nextStatusAt !== null,
      next: { ...current, nextStatusAt: null },
    };
  }

  let status: OrderStatus = current.status;
  let statusUpdatedAt = current.statusUpdatedAt;
  let nextStatusAt = current.nextStatusAt;
  let changed = false;

  // Recover gracefully if an active order is somehow missing nextStatusAt
  if (!nextStatusAt) {
    const delay = STATUS_DURATION_MS[status];
    if (!delay) {
      return { changed: false, next: current };
    }
    nextStatusAt = new Date(statusUpdatedAt.getTime() + delay);
    changed = true;
  }

  while (nextStatusAt && now.getTime() >= nextStatusAt.getTime()) {
    const nextStatus = getNextOrderStatus(status);
    if (!nextStatus) {
      nextStatusAt = null;
      changed = true;
      break;
    }

    status = nextStatus;
    statusUpdatedAt = nextStatusAt;
    changed = true;

    const delay = STATUS_DURATION_MS[status];
    nextStatusAt = delay ? new Date(statusUpdatedAt.getTime() + delay) : null;
  }

  return {
    changed,
    next: { status, statusUpdatedAt, nextStatusAt },
  };
}

export function isOrderCancellable(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

/**
 * Checks a persisted order against the current clock and persists any due transition.
 */
export async function syncOrderStatus(
  prisma: PrismaClient,
  order: {
    id: string;
    status: OrderStatus;
    statusUpdatedAt: Date;
    nextStatusAt: Date | null;
  },
  clock: Clock = systemClock,
): Promise<SimulatedOrderState> {
  const { changed, next } = computeSimulatedProgression(
    {
      status: order.status,
      statusUpdatedAt: order.statusUpdatedAt,
      nextStatusAt: order.nextStatusAt,
    },
    clock(),
  );

  if (changed) {
    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: next.status,
        statusUpdatedAt: next.statusUpdatedAt,
        nextStatusAt: next.nextStatusAt,
      },
    });
  }

  return next;
}
