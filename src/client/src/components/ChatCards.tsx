import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Flame,
  MapPin,
  ReceiptText,
  ShieldAlert,
  Star,
} from 'lucide-react';
import type { OrderView, PreviewCardData, RecommendedDish } from '../types';

export function cuisineVisual(cuisine: string): { emoji: string; gradient: string } {
  const key = cuisine.trim().toLowerCase();
  if (key.includes('south indian')) {
    return { emoji: '🥞', gradient: 'from-amber-400 via-orange-400 to-amber-600' };
  }
  if (key.includes('north indian')) {
    return { emoji: '🍛', gradient: 'from-orange-500 via-red-400 to-amber-500' };
  }
  if (key.includes('biryani')) {
    return { emoji: '🍲', gradient: 'from-amber-500 via-orange-600 to-rose-600' };
  }
  if (key.includes('chinese')) {
    return { emoji: '🍜', gradient: 'from-rose-500 via-red-500 to-orange-500' };
  }
  if (key.includes('street food')) {
    return { emoji: '🌮', gradient: 'from-yellow-400 via-orange-400 to-pink-500' };
  }
  if (key.includes('healthy')) {
    return { emoji: '🥗', gradient: 'from-emerald-400 via-teal-500 to-green-600' };
  }
  if (key.includes('dessert')) {
    return { emoji: '🍰', gradient: 'from-pink-400 via-rose-400 to-fuchsia-500' };
  }
  if (key.includes('seafood')) {
    return { emoji: '🦐', gradient: 'from-sky-400 via-cyan-500 to-blue-600' };
  }
  return { emoji: '🍽️', gradient: 'from-stone-400 via-orange-400 to-amber-500' };
}

export function ChatMarkdown({ content }: { content: string }) {
  return (
    <div className="twiggy-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        allowedElements={[
          'p',
          'strong',
          'em',
          'ul',
          'ol',
          'li',
          'code',
          'pre',
          'br',
          'blockquote',
          'a',
          'table',
          'thead',
          'tbody',
          'tr',
          'th',
          'td',
        ]}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function DishCarousel({
  dishes,
  loading,
  city,
  diet,
  allergens,
  onSelectDish,
}: {
  dishes: RecommendedDish[];
  loading: boolean;
  city: string;
  diet: string;
  allergens: string[];
  onSelectDish: (dish: RecommendedDish) => void;
}) {
  if (loading) {
    return (
      <div className="flex gap-3 overflow-hidden py-1">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="w-48 shrink-0 rounded-2xl border border-stone-200 bg-white overflow-hidden animate-pulse"
          >
            <div className="h-20 bg-stone-200" />
            <div className="p-2.5 space-y-1.5">
              <div className="h-3.5 bg-stone-200 rounded w-4/5" />
              <div className="h-3 bg-stone-100 rounded w-3/5" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (dishes.length === 0) {
    return null;
  }

  const renderCard = (dish: RecommendedDish, keyPrefix: string, isDup = false) => {
    const visual = cuisineVisual(dish.cuisine);
    return (
      <button
        key={`${keyPrefix}-${dish.dish_id}`}
        type="button"
        onClick={() => onSelectDish(dish)}
        aria-hidden={isDup ? true : undefined}
        tabIndex={isDup ? -1 : 0}
        className={`group text-left w-48 sm:w-52 shrink-0 rounded-2xl border border-stone-200 bg-white hover:border-orange-300 hover:shadow-md transition overflow-hidden cursor-pointer ${
          isDup ? 'twiggy-carousel-dup' : ''
        }`}
      >
        <div
          className={`relative h-20 bg-gradient-to-br ${visual.gradient} flex items-center justify-center`}
        >
          <span
            className="text-4xl drop-shadow-sm group-hover:scale-110 transition-transform select-none"
            role="img"
            aria-label={dish.cuisine}
          >
            {visual.emoji}
          </span>
          <span className="absolute top-2 left-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-stone-800 backdrop-blur-xs">
            ₹{dish.price}
          </span>
          <span className="absolute top-2 right-2 inline-flex items-center gap-0.5 rounded-full bg-black/45 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
            <Star className="h-2.5 w-2.5 fill-amber-300 text-amber-300" />
            {dish.rating.toFixed(1)}
          </span>
        </div>

        <div className="p-2.5 space-y-1">
          <p className="text-xs font-semibold text-stone-900 truncate">{dish.name}</p>
          <p className="text-[11px] text-stone-500 truncate">{dish.restaurant_name}</p>
          <div className="flex items-center justify-between text-[10px] text-stone-500 pt-0.5">
            <span className="inline-flex items-center gap-1">
              <span
                className={`h-2 w-2 rounded-full ${
                  dish.veg_type === 'veg'
                    ? 'bg-emerald-500'
                    : dish.veg_type === 'egg'
                      ? 'bg-amber-500'
                      : 'bg-rose-500'
                }`}
              />
              {dish.jain_friendly ? 'jain' : dish.veg_type}
            </span>
            <span className="inline-flex items-center gap-0.5">
              {dish.spice_level >= 3 && <Flame className="h-2.5 w-2.5 text-orange-500" />}
              <Clock className="h-2.5 w-2.5" />
              {dish.eta_minutes}m
            </span>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-stone-500 px-0.5">
        <span className="font-medium text-stone-700">
          Safe picks in {city} · click any dish to fill your prompt
        </span>
        <span>
          Filtered for <strong className="text-stone-700">{diet}</strong>
          {allergens.length > 0 ? `, no ${allergens.join(', ')}` : ''}
        </span>
      </div>
      <div className="twiggy-carousel-viewport overflow-hidden rounded-2xl -mx-1 px-1 py-1">
        <div className="twiggy-carousel-track">
          {dishes.map((d) => renderCard(d, 'orig', false))}
          {dishes.map((d) => renderCard(d, 'dup', true))}
        </div>
      </div>
    </div>
  );
}

export function OrderPreviewCard({
  preview,
  isPending,
  awaitingHighValue,
  onConfirm,
  onCancel,
}: {
  preview: PreviewCardData;
  isPending?: boolean;
  awaitingHighValue?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  const visual = cuisineVisual(preview.restaurant.cuisine);
  return (
    <div className="mt-2.5 rounded-2xl border border-amber-300 bg-gradient-to-br from-amber-50/80 to-white overflow-hidden shadow-xs">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-amber-200/80 bg-amber-50">
        <div className="flex items-center gap-2 min-w-0">
          <ReceiptText className="h-4 w-4 text-amber-600 shrink-0" />
          <span className="text-xs font-semibold text-amber-900 truncate">
            Server Order Preview · {visual.emoji} {preview.restaurant.name}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-white border border-amber-200 px-2 py-0.5 text-[10px] font-medium text-amber-800 shrink-0">
          <Clock className="h-2.5 w-2.5" />~{preview.restaurant.eta_minutes}m
        </span>
      </div>

      <div className="p-3.5 space-y-2.5 text-xs">
        <ul className="space-y-1">
          {preview.items.map((item) => (
            <li key={item.dish_id} className="flex items-center justify-between gap-2 text-stone-800">
              <span className="truncate">
                <strong className="font-semibold">{item.quantity}×</strong> {item.name}{' '}
                <span className="text-stone-400">@ ₹{item.unit_price}</span>
              </span>
              <span className="font-semibold shrink-0">₹{item.line_total}</span>
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-between pt-2 border-t border-stone-200/80 text-sm font-bold text-stone-900">
          <span>Verified Total</span>
          <span>₹{preview.total}</span>
        </div>

        <p className="flex items-center gap-1 text-[11px] text-stone-500 truncate">
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{preview.delivery_address}</span>
        </p>

        {preview.budget_exceeded && preview.max_total !== null && (
          <div className="flex items-center gap-1.5 rounded-lg bg-amber-100/80 px-2.5 py-1.5 text-[11px] text-amber-900">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>Exceeds budget of ₹{preview.max_total}</span>
          </div>
        )}

        {preview.requires_high_value_confirm && (
          <div className="flex items-center gap-1.5 rounded-lg bg-orange-100/90 px-2.5 py-1.5 text-[11px] text-orange-900">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>
              Above ₹{preview.high_value_threshold} — requires <strong>two</strong> explicit confirmations
            </span>
          </div>
        )}

        {isPending && onConfirm && onCancel && (
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-stone-300 bg-white hover:bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="rounded-lg bg-orange-500 hover:bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
            >
              {awaitingHighValue ? 'Yes, place order (2/2)' : 'Yes, confirm'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PlacedOrderCard({
  order,
  onTrackOrder,
}: {
  order: OrderView;
  onTrackOrder?: (orderId: string) => void;
}) {
  const visual = cuisineVisual(order.restaurant.cuisine);
  return (
    <div className="mt-2.5 rounded-2xl border border-emerald-300 bg-gradient-to-br from-emerald-50/80 to-white overflow-hidden shadow-xs">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-emerald-200/80 bg-emerald-50">
        <div className="flex items-center gap-2 min-w-0">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span className="text-xs font-semibold text-emerald-900 truncate">
            Order Placed · {visual.emoji} {order.restaurant.name}
          </span>
        </div>
        <span className="rounded-full bg-emerald-600 text-white px-2 py-0.5 text-[10px] font-semibold shrink-0">
          {order.status}
        </span>
      </div>

      <div className="p-3.5 space-y-2 text-xs">
        <ul className="space-y-1">
          {order.items.map((item) => (
            <li key={item.dish_id} className="flex items-center justify-between gap-2 text-stone-800">
              <span className="truncate">
                <strong>{item.quantity}×</strong> {item.name}
              </span>
              <span className="font-semibold shrink-0">₹{item.line_total}</span>
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-between pt-2 border-t border-stone-200/80">
          <div>
            <p className="text-sm font-bold text-stone-900">₹{order.total}</p>
            <p className="text-[10px] font-mono text-stone-500">
              {order.id} · ETA ~{order.eta_minutes}m
            </p>
          </div>
          {onTrackOrder && (
            <button
              type="button"
              onClick={() => onTrackOrder(order.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
            >
              <span>Track live</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

