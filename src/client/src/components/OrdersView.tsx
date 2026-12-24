import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, PackageCheck, RefreshCw, XCircle } from 'lucide-react';
import { ORDER_STATUSES } from '../../../shared/constants';
import { api, ApiError, streamSse } from '../api';
import type { OrderView } from '../types';

const ACTIVE_STEPS = ORDER_STATUSES.filter((s) => s !== 'CANCELLED');

interface OrdersViewProps {
  highlightOrderId?: string | null;
}

export function OrdersView({ highlightOrderId }: OrdersViewProps) {
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  async function fetchOrders() {
    setError(null);
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load orders.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchOrders();
  }, []);

  // Subscribe to live SSE updates for every active (non-final) order
  useEffect(() => {
    const activeOrders = orders.filter(
      (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
    );
    if (activeOrders.length === 0) return;

    const controllers = activeOrders.map((order) => {
      const ctrl = new AbortController();
      void streamSse(
        `/api/orders/${encodeURIComponent(order.id)}/stream`,
        { method: 'GET' },
        ({ event, data }) => {
          if (event === 'order_status' && data && typeof data === 'object') {
            const updated = data as OrderView;
            setOrders((prev) =>
              prev.map((item) => (item.id === updated.id ? updated : item)),
            );
          }
        },
        ctrl.signal,
      ).catch(() => undefined);
      return ctrl;
    });

    return () => {
      controllers.forEach((c) => c.abort());
    };
  }, [orders.map((o) => `${o.id}:${o.status}`).join('|')]);

  async function handleCancel(orderId: string) {
    setCancellingId(orderId);
    setError(null);
    try {
      const updated = await api.cancelOrder(orderId, 'Cancelled from Orders view');
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel order.');
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold text-stone-900">Your Orders</h2>
          <p className="text-xs text-stone-500">
            Live status streamed over SSE · Cancellation allowed in PLACED and ACCEPTED
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchOrders()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-stone-500">Loading orders...</div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl twiggy-glass-strong border border-white/80 p-10 text-center text-stone-500 space-y-2 shadow-sm">
          <PackageCheck className="h-10 w-10 mx-auto opacity-30" />
          <p className="text-sm font-medium">No orders yet</p>
          <p className="text-xs">Start a chat with Genie to place your first guarded order.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const stepIndex =
              order.status === 'CANCELLED' ? -1 : ACTIVE_STEPS.indexOf(order.status);
            const isCancelled = order.status === 'CANCELLED';
            const isHighlighted = order.id === highlightOrderId;

            return (
              <article
                key={order.id}
                className={`rounded-2xl twiggy-glass-strong border p-5 shadow-sm space-y-4 ${
                  isHighlighted ? 'border-orange-400 ring-2 ring-orange-200' : 'border-white/80'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-stone-900">{order.restaurant.name}</h3>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          isCancelled
                            ? 'bg-red-100 text-red-700'
                            : order.status === 'DELIVERED'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-orange-100 text-orange-700'
                        }`}
                      >
                        {isCancelled ? (
                          <XCircle className="h-3 w-3" />
                        ) : order.status === 'DELIVERED' ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <Clock className="h-3 w-3 animate-pulse" />
                        )}
                        {order.status}
                      </span>
                    </div>
                    <p className="text-xs text-stone-500 mt-0.5 font-mono">
                      ID: {order.id} · ETA ~{order.eta_minutes} min ·{' '}
                      {new Date(order.placed_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold text-stone-900">₹{order.total}</p>
                    {order.cancellable && (
                      <button
                        type="button"
                        disabled={cancellingId === order.id}
                        onClick={() => void handleCancel(order.id)}
                        className="mt-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-50 px-2.5 py-1 text-xs font-medium text-red-700 cursor-pointer"
                      >
                        {cancellingId === order.id ? 'Cancelling...' : 'Cancel order'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Status stepper */}
                {!isCancelled && (
                  <div className="grid grid-cols-5 gap-1 pt-1">
                    {ACTIVE_STEPS.map((step, idx) => {
                      const reached = idx <= stepIndex;
                      return (
                        <div key={step} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full transition-colors ${
                              reached ? 'bg-orange-500' : 'bg-stone-200'
                            }`}
                          />
                          <p
                            className={`text-[10px] truncate ${
                              reached ? 'text-orange-700 font-semibold' : 'text-stone-400'
                            }`}
                          >
                            {step.replace(/_/g, ' ')}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                <ul className="border-t border-stone-100 pt-3 space-y-1 text-xs text-stone-600">
                  {order.items.map((item) => (
                    <li key={item.dish_id} className="flex justify-between">
                      <span>
                        {item.quantity}× {item.name}
                      </span>
                      <span className="font-medium text-stone-800">₹{item.line_total}</span>
                    </li>
                  ))}
                </ul>

                <p className="text-xs text-stone-400">Delivering to: {order.delivery_address}</p>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
