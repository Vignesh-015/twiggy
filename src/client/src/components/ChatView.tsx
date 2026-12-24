import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  Send,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
  Trash2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { api, ApiError, streamSse } from '../api';
import type {
  CartView,
  ChatMessage,
  ChatMessageMeta,
  ChatSessionSummary,
  ConfirmationState,
  OrderView,
  PreviewCardData,
  RecommendedDish,
  ToolTraceEntry,
  UserProfile,
} from '../types';
import {
  ChatMarkdown,
  CuisinePhotoStrip,
  cuisineVisual,
  DishCarousel,
  OrderPreviewCard,
  PlacedOrderCard,
} from './ChatCards';

interface ChatViewProps {
  user: UserProfile;
  cart: CartView | null;
  onCartUpdated: (cart: CartView) => void;
  onOrderPlaced: (order: OrderView) => void;
  onTrackOrder: (orderId: string) => void;
}

const EMPTY_CONFIRM: ConfirmationState = {
  awaitingFirstConfirm: false,
  awaitingHighValueConfirm: false,
  unlocked: false,
  total: null,
  maxTotal: null,
  requiresHighValueConfirm: false,
  budgetExceeded: false,
};

function ToolTrace({
  tools,
  meta,
}: {
  tools: ToolTraceEntry[];
  meta?: ChatMessageMeta;
}) {
  const [open, setOpen] = useState(false);
  if (tools.length === 0 && !meta) return null;

  return (
    <div className="mt-2 pt-1.5 border-t border-stone-200/70">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 hover:text-stone-800 cursor-pointer"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Wrench className="h-3 w-3" />
        <span>
          {tools.length} tool call{tools.length === 1 ? '' : 's'}
        </span>
        {meta && (
          <span className="ml-1 rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-mono text-stone-600">
            {meta.provider}/{meta.model}
            {meta.usedFallback ? ' (fallback)' : ''} · {meta.latencyMs}ms
          </span>
        )}
      </button>

      {open && (
        <ul className="mt-1.5 space-y-1">
          {tools.map((t) => (
            <li
              key={t.id}
              className="rounded-lg bg-white/95 border border-stone-200 px-2 py-1 text-[11px] shadow-2xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono text-stone-800">
                  {t.ok === false ? (
                    <XCircle className="h-3 w-3 text-red-500 shrink-0" />
                  ) : t.ok === true ? (
                    <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
                  ) : (
                    <Clock className="h-3 w-3 text-amber-500 shrink-0 animate-pulse" />
                  )}
                  <span className="font-semibold">{t.name}</span>
                  {t.errorCode && (
                    <span className="rounded bg-red-100 text-red-700 px-1 py-0.5 text-[10px]">
                      {t.errorCode}
                    </span>
                  )}
                </div>
                {t.durationMs !== undefined && (
                  <span className="text-[10px] text-stone-400">{t.durationMs}ms</span>
                )}
              </div>
              {t.summary && <p className="mt-0.5 text-stone-600">{t.summary}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ChatView({
  user,
  cart,
  onCartUpdated,
  onOrderPlaced,
  onTrackOrder,
}: ChatViewProps) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmationState>(EMPTY_CONFIRM);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveTools, setLiveTools] = useState<ToolTraceEntry[]>([]);
  const [livePreviewCard, setLivePreviewCard] = useState<PreviewCardData | null>(null);
  const [liveOrderCard, setLiveOrderCard] = useState<OrderView | null>(null);
  const [recommendedDishes, setRecommendedDishes] = useState<RecommendedDish[]>([]);
  const [loadingDishes, setLoadingDishes] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cartOpenMobile, setCartOpenMobile] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, liveTools, livePreviewCard, liveOrderCard]);

  // Fetch safe recommended dishes matching user's city, diet, and allergens
  useEffect(() => {
    let active = true;
    setLoadingDishes(true);
    api
      .getRecommendedDishes(16)
      .then((res) => {
        if (active) setRecommendedDishes(res.dishes);
      })
      .catch(() => {
        if (active) setRecommendedDishes([]);
      })
      .finally(() => {
        if (active) setLoadingDishes(false);
      });
    return () => {
      active = false;
    };
  }, [user.city, user.diet, user.allergens.join(',')]);

  useEffect(() => {
    let active = true;
    api
      .listSessions()
      .then((res) => {
        if (!active) return;
        setSessions(res.sessions);
        if (res.sessions[0]) {
          void loadSession(res.sessions[0].id);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, []);

  async function loadSession(sessionId: string) {
    setError(null);
    try {
      const res = await api.getSession(sessionId);
      setActiveSessionId(res.session.id);
      setMessages(res.messages);
      const preview = res.session.pendingPreview ?? null;
      setConfirmState({
        awaitingFirstConfirm: Boolean(preview && res.session.awaitingFirstConfirm),
        awaitingHighValueConfirm: Boolean(preview && res.session.awaitingHighValueConfirm),
        unlocked: false,
        total: preview?.total ?? null,
        maxTotal: preview?.maxTotal ?? null,
        requiresHighValueConfirm: preview?.requiresHighValueConfirm ?? false,
        budgetExceeded: preview?.budgetExceeded ?? false,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load chat session.');
    }
  }

  function startNewChat() {
    abortRef.current?.abort();
    setActiveSessionId(null);
    setMessages([]);
    setConfirmState(EMPTY_CONFIRM);
    setStreamingText('');
    setLiveTools([]);
    setLivePreviewCard(null);
    setLiveOrderCard(null);
    setError(null);
  }

  function handleSelectDish(dish: RecommendedDish) {
    setInput(`Order 1 ${dish.name} from ${dish.restaurant_name} (${dish.restaurant_id})`);
    inputRef.current?.focus();
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;

    setError(null);
    setInput('');
    setStreaming(true);
    setStreamingText('');
    setLiveTools([]);
    setLivePreviewCard(null);
    setLiveOrderCard(null);

    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamSse(
        '/api/chat/stream',
        {
          method: 'POST',
          body: JSON.stringify({
            sessionId: activeSessionId ?? undefined,
            message: trimmed,
          }),
        },
        ({ event, data }) => {
          const payload = (data ?? {}) as Record<string, unknown>;
          if (event === 'session' && typeof payload.sessionId === 'string') {
            setActiveSessionId(payload.sessionId);
          } else if (event === 'text_delta' && typeof payload.delta === 'string') {
            setStreamingText((prev) => prev + String(payload.delta));
          } else if (event === 'tool_call') {
            setLiveTools((prev) => [
              ...prev,
              {
                id: String(payload.id),
                name: String(payload.name),
                args: (payload.args ?? {}) as Record<string, unknown>,
              },
            ]);
          } else if (event === 'tool_result') {
            setLiveTools((prev) =>
              prev.map((t) =>
                t.id === String(payload.id)
                  ? {
                      ...t,
                      ok: Boolean(payload.ok),
                      errorCode: payload.errorCode ? String(payload.errorCode) : undefined,
                      summary: payload.summary ? String(payload.summary) : undefined,
                      durationMs:
                        typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
                    }
                  : t,
              ),
            );
          } else if (event === 'preview_card' && payload.preview) {
            setLivePreviewCard(payload.preview as PreviewCardData);
          } else if (event === 'cart_updated' && payload.cart) {
            onCartUpdated(payload.cart as CartView);
          } else if (event === 'confirmation_state') {
            setConfirmState(payload as unknown as ConfirmationState);
          } else if (event === 'order_placed' && payload.order) {
            const placed = payload.order as OrderView;
            setLiveOrderCard(placed);
            onOrderPlaced(placed);
          } else if (event === 'done' && payload.message) {
            const assistantMsg = payload.message as ChatMessage;
            setMessages((prev) => [...prev, assistantMsg]);
            setStreamingText('');
            setLiveTools([]);
            setLivePreviewCard(null);
            setLiveOrderCard(null);
            api
              .listSessions()
              .then((res) => setSessions(res.sessions))
              .catch(() => undefined);
          } else if (event === 'error') {
            setError(String(payload.message ?? 'Agent error.'));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof ApiError ? err.message : 'Failed to stream response.');
      }
    } finally {
      setStreaming(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(input);
  }

  async function handleCartQty(dishId: string, nextQty: number) {
    if (streaming) return;
    setCartBusy(true);
    setError(null);
    try {
      const updated =
        nextQty <= 0 ? await api.removeCartItem(dishId) : await api.updateCartItem(dishId, nextQty);
      onCartUpdated(updated);
      setConfirmState(EMPTY_CONFIRM);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update cart.');
    } finally {
      setCartBusy(false);
    }
  }

  async function handleClearCart() {
    if (streaming) return;
    setCartBusy(true);
    setError(null);
    try {
      const updated = await api.clearCart();
      onCartUpdated(updated);
      setConfirmState(EMPTY_CONFIRM);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not clear cart.');
    } finally {
      setCartBusy(false);
    }
  }

  const starterPrompts = [
    `Spicy meal under ₹${user.defaultBudget ?? 400}`,
    'Something quick & high-rated',
    'Surprise me with something nice',
    'Show open restaurants nearby',
  ];

  // Identify the latest message containing a preview card so inline actions only show on the active one
  const lastPreviewMsgIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.toolTrace?.previewCard) return i;
    }
    return -1;
  })();

  const cartDisabled = cartBusy || streaming;

  const cartPanel = (
    <div className="flex flex-col h-full twiggy-glass-strong border-l border-white/70">
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-orange-100/80">
        <div className="flex items-center gap-2 font-semibold text-sm text-stone-900">
          <ShoppingBag className="h-4 w-4 text-orange-500" />
          <span>Live Cart</span>
          {cart && cart.item_count > 0 && (
            <span className="rounded-full bg-orange-100 text-orange-700 px-1.5 py-0.5 text-[11px] font-semibold">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {cart && cart.items.length > 0 && (
            <button
              type="button"
              disabled={cartDisabled}
              onClick={handleClearCart}
              className="text-[11px] text-stone-500 hover:text-red-600 disabled:opacity-40 cursor-pointer"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setCartOpenMobile(false)}
            className="lg:hidden p-1 text-stone-500 hover:text-stone-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {streaming && cart && cart.items.length > 0 && (
          <p className="rounded-lg bg-stone-100 px-2.5 py-1.5 text-[11px] text-stone-500">
            Cart controls paused while Genie updates your order.
          </p>
        )}

        {!cart || cart.items.length === 0 ? (
          <div className="text-center py-8 px-3 text-stone-400 space-y-1.5">
            <ShoppingBag className="h-8 w-8 mx-auto opacity-35" />
            <p className="text-xs font-medium text-stone-500">Cart is empty</p>
            <p className="text-[11px]">Click a dish card or ask Genie to add items.</p>
          </div>
        ) : (
          <>
            {cart.restaurant && (
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-2.5 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs text-stone-900 truncate">
                    {cuisineVisual(cart.restaurant.cuisine).emoji} {cart.restaurant.name}
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${
                      cart.restaurant.is_open_now
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-red-100 text-red-700'
                    }`}
                  >
                    {cart.restaurant.is_open_now ? 'Open' : 'Closed'}
                  </span>
                </div>
                <p className="text-[11px] text-stone-500 truncate">
                  {cart.restaurant.cuisine} · ~{cart.eta_minutes}m
                </p>
              </div>
            )}

            <ul className="space-y-2">
              {cart.items.map((item) => (
                <li
                  key={item.dish_id}
                  className="rounded-xl border border-stone-200 p-2.5 flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-stone-900 truncate">{item.name}</p>
                    <p className="text-[11px] text-stone-500">
                      ₹{item.unit_price} · {item.jain_friendly ? 'jain' : item.veg_type}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="text-xs font-semibold text-stone-900">
                      ₹{item.line_total}
                    </span>
                    <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                      <button
                        type="button"
                        disabled={cartDisabled}
                        onClick={() => handleCartQty(item.dish_id, item.quantity - 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 disabled:opacity-40 cursor-pointer"
                        aria-label="Decrease quantity"
                      >
                        {item.quantity === 1 ? (
                          <Trash2 className="h-3 w-3 text-red-500" />
                        ) : (
                          <Minus className="h-3 w-3" />
                        )}
                      </button>
                      <span className="px-1.5 text-[11px] font-medium">{item.quantity}</span>
                      <button
                        type="button"
                        disabled={cartDisabled}
                        onClick={() => handleCartQty(item.dish_id, item.quantity + 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 disabled:opacity-40 cursor-pointer"
                        aria-label="Increase quantity"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {cart.budget_exceeded && (
              <div className="flex items-start gap-1.5 rounded-xl bg-amber-50 border border-amber-200 p-2 text-[11px] text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>Over budget (₹{cart.profile_budget}).</span>
              </div>
            )}

            {cart.requires_high_value_confirm && (
              <div className="flex items-start gap-1.5 rounded-xl bg-orange-50 border border-orange-200 p-2 text-[11px] text-orange-800">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>Above ₹2,000: needs 2 confirms.</span>
              </div>
            )}
          </>
        )}
      </div>

      {cart && cart.items.length > 0 && (
        <div className="border-t border-stone-200 px-3.5 py-2.5 space-y-1 bg-stone-50">
          <div className="flex justify-between text-[11px] text-stone-500">
            <span>Subtotal</span>
            <span>₹{cart.subtotal}</span>
          </div>
          <div className="flex justify-between text-xs font-bold text-stone-900 pt-1 border-t border-stone-200">
            <span>Server Total</span>
            <span>₹{cart.total}</span>
          </div>
        </div>
      )}
    </div>
  );

  const hasPendingConfirmBanner =
    (confirmState.awaitingFirstConfirm || confirmState.awaitingHighValueConfirm) && !streaming;

  return (
    <div className="flex-1 min-h-0 flex justify-center overflow-hidden p-0 lg:p-3">
      <div className="flex flex-1 min-h-0 w-full max-w-[1220px] twiggy-glass lg:rounded-3xl lg:border border-white/80 lg:shadow-lg relative overflow-hidden">
        {/* Centered Chat Column (~850px max) */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Session Bar */}
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-orange-100/80 bg-white/80">
            <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
              <button
                type="button"
                onClick={startNewChat}
                className="shrink-0 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 px-2.5 py-1 text-[11px] font-medium text-stone-700 cursor-pointer"
              >
                + New chat
              </button>
              {sessions.slice(0, 4).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void loadSession(s.id)}
                  className={`shrink-0 max-w-[150px] truncate rounded-lg px-2 py-1 text-[11px] transition cursor-pointer ${
                    s.id === activeSessionId
                      ? 'bg-orange-100 text-orange-800 font-medium'
                      : 'text-stone-500 hover:bg-stone-100'
                  }`}
                >
                  {s.title}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setCartOpenMobile(true)}
              className="lg:hidden inline-flex items-center gap-1 rounded-lg bg-orange-50 border border-orange-200 px-2 py-1 text-[11px] font-medium text-orange-700 shrink-0"
            >
              <ShoppingBag className="h-3.5 w-3.5" />
              <span>{cart?.item_count ?? 0}</span>
            </button>
          </div>

          {/* Scrollable Message Area */}
          <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-3">
            <div className="max-w-[850px] mx-auto space-y-3">
              {messages.length === 0 && !streaming && (
                <div className="py-2 space-y-3.5">
                  <div className="rounded-2xl bg-gradient-to-br from-orange-500/95 via-amber-500/95 to-rose-500/90 text-white p-4 sm:p-5 shadow-md space-y-3">
                    <div className="flex items-center gap-2.5">
                      <div className="h-9 w-9 rounded-xl bg-white/20 text-white flex items-center justify-center shrink-0 backdrop-blur-xs">
                        <Sparkles className="h-5 w-5" />
                      </div>
                      <div>
                        <h2 className="text-base sm:text-lg font-bold leading-snug">
                          Hey {user.name.split(' ')[0]}, what sounds good in {user.city}?
                        </h2>
                        <p className="text-xs text-white/90">
                          Enforcing <strong>{user.diet}</strong>
                          {user.allergens.length > 0
                            ? ` & blocking ${user.allergens.join(', ')}`
                            : ''}{' '}
                          server-side on every cart edit and order.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {starterPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void sendMessage(prompt)}
                          className="rounded-full bg-white/95 hover:bg-white text-stone-800 px-3 py-1 text-xs font-medium shadow-xs transition cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Slow, seamless local food-photo carousel */}
                  <CuisinePhotoStrip
                    onSelectCuisine={(cuisine) => {
                      setInput(`Find open ${cuisine} options in ${user.city}`);
                      inputRef.current?.focus();
                    }}
                  />

                  <DishCarousel
                    dishes={recommendedDishes}
                    loading={loadingDishes}
                    city={user.city}
                    diet={user.diet}
                    allergens={user.allergens}
                    onSelectDish={handleSelectDish}
                  />
                </div>
              )}

              {messages.map((msg, idx) => {
                const previewCard = msg.toolTrace?.previewCard ?? null;
                const orderCard = msg.toolTrace?.orderCard ?? null;
                const isActivePreview =
                  idx === lastPreviewMsgIndex &&
                  hasPendingConfirmBanner &&
                  Boolean(previewCard);

                return (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[90%] sm:max-w-[82%] rounded-2xl px-3.5 py-2 text-sm shadow-xs ${
                        msg.role === 'user'
                          ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white'
                          : 'bg-white/95 border border-stone-200/90 text-stone-900'
                      }`}
                    >
                      {msg.role === 'assistant' ? (
                        <ChatMarkdown content={msg.content} />
                      ) : (
                        <div className="whitespace-pre-wrap break-words leading-snug">
                          {msg.content}
                        </div>
                      )}

                      {msg.role === 'assistant' && previewCard && (
                        <OrderPreviewCard
                          preview={previewCard}
                          isPending={isActivePreview}
                          awaitingHighValue={confirmState.awaitingHighValueConfirm}
                          onConfirm={() => void sendMessage('yes')}
                          onCancel={() => void sendMessage('no')}
                        />
                      )}

                      {msg.role === 'assistant' && orderCard && (
                        <PlacedOrderCard order={orderCard} onTrackOrder={onTrackOrder} />
                      )}

                      {msg.role === 'assistant' && msg.toolTrace && (
                        <ToolTrace tools={msg.toolTrace.tools} meta={msg.toolTrace.meta} />
                      )}
                    </div>
                  </div>
                );
              })}

              {streaming && (
                <div className="flex justify-start">
                  <div className="max-w-[90%] sm:max-w-[82%] rounded-2xl px-3.5 py-2 text-sm bg-white border border-stone-200 text-stone-800 shadow-xs">
                    {streamingText ? (
                      <>
                        <ChatMarkdown content={streamingText} />
                        <span className="inline-block w-1.5 h-3.5 mt-0.5 bg-orange-500 align-middle animate-pulse" />
                      </>
                    ) : (
                      <p className="text-stone-400 text-xs animate-pulse">
                        Genie is working with MCP tools...
                      </p>
                    )}
                    {livePreviewCard && <OrderPreviewCard preview={livePreviewCard} />}
                    {liveOrderCard && (
                      <PlacedOrderCard order={liveOrderCard} onTrackOrder={onTrackOrder} />
                    )}
                    {liveTools.length > 0 && <ToolTrace tools={liveTools} />}
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                  {error}
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Code-enforced Confirmation Banner (fallback when active preview is scrolled above) */}
          {hasPendingConfirmBanner && (
            <div className="px-3 sm:px-5 pb-1.5">
              <div
                className={`max-w-[850px] mx-auto rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                  confirmState.awaitingHighValueConfirm
                    ? 'bg-orange-50 border-orange-300 text-orange-900'
                    : 'bg-amber-50 border-amber-300 text-amber-900'
                }`}
              >
                <p className="text-xs font-medium">
                  {confirmState.awaitingHighValueConfirm
                    ? `Second confirmation needed (₹${confirmState.total} > ₹2,000)`
                    : `Preview pending confirmation (₹${confirmState.total})`}
                </p>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void sendMessage('no')}
                    className="rounded-lg border border-stone-300 bg-white hover:bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendMessage('yes')}
                    className="rounded-lg bg-orange-500 hover:bg-orange-600 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    {confirmState.awaitingHighValueConfirm ? 'Yes, place (2/2)' : 'Yes, confirm'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Composer */}
          <form
            onSubmit={handleSubmit}
            className="border-t border-orange-100/80 bg-white/88 px-3 sm:px-5 py-2.5"
          >
            <div className="max-w-[850px] mx-auto flex items-center gap-2">
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={streaming}
                placeholder={
                  confirmState.awaitingHighValueConfirm
                    ? 'Type "yes" for final confirmation above ₹2,000, or ask to change...'
                    : confirmState.awaitingFirstConfirm
                      ? 'Type "yes" to confirm, or ask to edit your cart...'
                      : 'Ask Genie to search, add, swap, preview, or track an order...'
                }
                className="flex-1 rounded-xl border border-stone-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 disabled:bg-stone-100"
              />
              <button
                type="submit"
                disabled={streaming || !input.trim()}
                className="inline-flex items-center justify-center rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white px-3.5 py-2 text-sm font-semibold transition cursor-pointer"
                aria-label="Send message"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </form>
        </div>

        {/* Desktop Compact Cart Sidebar */}
        <aside className="hidden lg:block w-72 xl:w-80 shrink-0">{cartPanel}</aside>

        {/* Mobile Cart Drawer */}
        {cartOpenMobile && (
          <div className="lg:hidden fixed inset-0 z-40 flex justify-end bg-black/30">
            <div className="w-80 max-w-[90vw] h-full shadow-xl">{cartPanel}</div>
          </div>
        )}
      </div>
    </div>
  );
}
