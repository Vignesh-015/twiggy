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
  ToolTraceEntry,
  UserProfile,
} from '../types';

interface ChatViewProps {
  user: UserProfile;
  cart: CartView | null;
  onCartUpdated: (cart: CartView) => void;
  onOrderPlaced: (order: OrderView) => void;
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
    <div className="mt-2 pt-2 border-t border-stone-200/70">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-500 hover:text-stone-800 cursor-pointer"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <Wrench className="h-3 w-3" />
        <span>
          {tools.length} tool call{tools.length === 1 ? '' : 's'}
        </span>
        {meta && (
          <span className="ml-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-mono text-stone-600">
            {meta.provider}/{meta.model}
            {meta.usedFallback ? ' (fallback)' : ''} · {meta.latencyMs}ms
          </span>
        )}
      </button>

      {open && (
        <ul className="mt-2 space-y-1.5">
          {tools.map((t) => (
            <li
              key={t.id}
              className="rounded-lg bg-stone-50 border border-stone-200 px-2.5 py-1.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono text-stone-800">
                  {t.ok === false ? (
                    <XCircle className="h-3.5 w-3.5 text-red-500 shrink-0" />
                  ) : t.ok === true ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 text-amber-500 shrink-0 animate-pulse" />
                  )}
                  <span className="font-semibold">{t.name}</span>
                  {t.errorCode && (
                    <span className="rounded bg-red-100 text-red-700 px-1.5 py-0.5 text-[10px]">
                      {t.errorCode}
                    </span>
                  )}
                </div>
                {t.durationMs !== undefined && (
                  <span className="text-[11px] text-stone-400">{t.durationMs}ms</span>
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
}: ChatViewProps) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmationState>(EMPTY_CONFIRM);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveTools, setLiveTools] = useState<ToolTraceEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cartOpenMobile, setCartOpenMobile] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, liveTools]);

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
    setError(null);
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;

    setError(null);
    setInput('');
    setStreaming(true);
    setStreamingText('');
    setLiveTools([]);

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
          } else if (event === 'cart_updated' && payload.cart) {
            onCartUpdated(payload.cart as CartView);
          } else if (event === 'confirmation_state') {
            setConfirmState(payload as unknown as ConfirmationState);
          } else if (event === 'order_placed' && payload.order) {
            onOrderPlaced(payload.order as OrderView);
          } else if (event === 'done' && payload.message) {
            const assistantMsg = payload.message as ChatMessage;
            setMessages((prev) => [...prev, assistantMsg]);
            setStreamingText('');
            setLiveTools([]);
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
    `Find something tasty in ${user.city} under ₹${user.defaultBudget ?? 400}`,
    'Surprise me with something nice',
    'Show me open restaurants nearby',
  ];

  const cartPanel = (
    <div className="flex flex-col h-full bg-white border-l border-stone-200">
      <div className="flex items-center justify-between px-4 py-3 border-b border-stone-200">
        <div className="flex items-center gap-2 font-semibold text-stone-900">
          <ShoppingBag className="h-4 w-4 text-orange-500" />
          <span>Live Cart</span>
          {cart && cart.item_count > 0 && (
            <span className="rounded-full bg-orange-100 text-orange-700 px-2 py-0.5 text-xs font-medium">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {cart && cart.items.length > 0 && (
            <button
              type="button"
              disabled={cartBusy}
              onClick={handleClearCart}
              className="text-xs text-stone-500 hover:text-red-600 cursor-pointer"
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

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {!cart || cart.items.length === 0 ? (
          <div className="text-center py-12 text-stone-400 space-y-2">
            <ShoppingBag className="h-10 w-10 mx-auto opacity-40" />
            <p className="text-sm">Your cart is empty.</p>
            <p className="text-xs">Ask Genie to find dishes matching your profile.</p>
          </div>
        ) : (
          <>
            {cart.restaurant && (
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-stone-900">
                    {cart.restaurant.name}
                  </span>
                  <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                      cart.restaurant.is_open_now
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-red-100 text-red-700'
                    }`}
                  >
                    {cart.restaurant.is_open_now ? 'Open' : 'Closed'}
                  </span>
                </div>
                <p className="text-xs text-stone-500">
                  {cart.restaurant.cuisine} · {cart.restaurant.city} · ETA ~{cart.eta_minutes} min
                </p>
              </div>
            )}

            <ul className="space-y-2.5">
              {cart.items.map((item) => (
                <li
                  key={item.dish_id}
                  className="rounded-xl border border-stone-200 p-3 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-stone-900 truncate">{item.name}</p>
                    <p className="text-xs text-stone-500">
                      ₹{item.unit_price} each · {item.veg_type}
                      {item.jain_friendly ? ' · jain' : ''}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5 shrink-0">
                    <span className="text-sm font-semibold text-stone-900">
                      ₹{item.line_total}
                    </span>
                    <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                      <button
                        type="button"
                        disabled={cartBusy}
                        onClick={() => handleCartQty(item.dish_id, item.quantity - 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 cursor-pointer"
                        aria-label="Decrease quantity"
                      >
                        {item.quantity === 1 ? (
                          <Trash2 className="h-3.5 w-3.5 text-red-500" />
                        ) : (
                          <Minus className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <span className="px-2 text-xs font-medium">{item.quantity}</span>
                      <button
                        type="button"
                        disabled={cartBusy}
                        onClick={() => handleCartQty(item.dish_id, item.quantity + 1)}
                        className="p-1 text-stone-600 hover:text-stone-900 cursor-pointer"
                        aria-label="Increase quantity"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {cart.budget_exceeded && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-800">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Total exceeds your profile budget of ₹{cart.profile_budget}. Confirmation will ask to override it.
                </span>
              </div>
            )}

            {cart.requires_high_value_confirm && (
              <div className="flex items-start gap-2 rounded-xl bg-orange-50 border border-orange-200 p-2.5 text-xs text-orange-800">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Orders above ₹2,000 require <strong>two explicit confirmations</strong> before placing.
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {cart && cart.items.length > 0 && (
        <div className="border-t border-stone-200 p-4 space-y-2 bg-stone-50">
          <div className="flex justify-between text-xs text-stone-500">
            <span>Subtotal</span>
            <span>₹{cart.subtotal}</span>
          </div>
          <div className="flex justify-between text-xs text-stone-500">
            <span>Delivery fee</span>
            <span>₹{cart.delivery_fee}</span>
          </div>
          <div className="flex justify-between text-sm font-bold text-stone-900 pt-1 border-t border-stone-200">
            <span>Server-computed Total</span>
            <span>₹{cart.total}</span>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex flex-1 min-h-0 relative overflow-hidden">
      {/* Main chat column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Session bar */}
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-stone-200 bg-white">
          <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
            <button
              type="button"
              onClick={startNewChat}
              className="shrink-0 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-700 cursor-pointer"
            >
              + New chat
            </button>
            {sessions.slice(0, 4).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => void loadSession(s.id)}
                className={`shrink-0 max-w-[160px] truncate rounded-lg px-2.5 py-1 text-xs transition cursor-pointer ${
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
            className="lg:hidden inline-flex items-center gap-1.5 rounded-lg bg-orange-50 border border-orange-200 px-2.5 py-1 text-xs font-medium text-orange-700 shrink-0"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>{cart?.item_count ?? 0}</span>
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-5 space-y-4">
          {messages.length === 0 && !streaming && (
            <div className="max-w-xl mx-auto py-10 text-center space-y-4">
              <div className="h-12 w-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center mx-auto">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="text-xl font-semibold text-stone-900">
                What are you craving, {user.name.split(' ')[0]}?
              </h2>
              <p className="text-sm text-stone-500">
                I enforce your <strong>{user.diet}</strong> diet
                {user.allergens.length > 0
                  ? ` and block ${user.allergens.join(', ')}`
                  : ''}{' '}
                server-side before anything enters your cart.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                {starterPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt)}
                    className="rounded-full bg-white border border-stone-200 hover:border-orange-300 px-3.5 py-1.5 text-xs font-medium text-stone-700 shadow-xs transition cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-sm shadow-xs ${
                  msg.role === 'user'
                    ? 'bg-orange-500 text-white'
                    : 'bg-white border border-stone-200 text-stone-800'
                }`}
              >
                <div className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</div>
                {msg.role === 'assistant' && msg.toolTrace && (
                  <ToolTrace tools={msg.toolTrace.tools} meta={msg.toolTrace.meta} />
                )}
              </div>
            </div>
          ))}

          {streaming && (
            <div className="flex justify-start">
              <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-sm bg-white border border-stone-200 text-stone-800 shadow-xs">
                {streamingText ? (
                  <div className="whitespace-pre-wrap break-words leading-relaxed">
                    {streamingText}
                    <span className="inline-block w-1.5 h-4 ml-0.5 bg-orange-500 align-middle animate-pulse" />
                  </div>
                ) : (
                  <p className="text-stone-400 text-xs animate-pulse">
                    Genie is working with MCP tools...
                  </p>
                )}
                {liveTools.length > 0 && <ToolTrace tools={liveTools} />}
              </div>
            </div>
          )}

          {error && (
            <div className="max-w-xl mx-auto rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Code-enforced Confirmation Banners */}
        {(confirmState.awaitingFirstConfirm || confirmState.awaitingHighValueConfirm) &&
          !streaming && (
            <div
              className={`mx-4 mb-2 rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                confirmState.awaitingHighValueConfirm
                  ? 'bg-orange-50 border-orange-300 text-orange-900'
                  : 'bg-amber-50 border-amber-300 text-amber-900'
              }`}
            >
              <div className="text-xs sm:text-sm">
                <p className="font-semibold">
                  {confirmState.awaitingHighValueConfirm
                    ? `Second confirmation required (total ₹${confirmState.total} > ₹2,000)`
                    : `Preview ready (total ₹${confirmState.total}) — confirm to proceed`}
                </p>
                <p className="text-xs opacity-80">
                  {confirmState.budgetExceeded && confirmState.maxTotal
                    ? `Exceeds budget of ₹${confirmState.maxTotal}. `
                    : ''}
                  place_order stays locked in server code until you reply clearly.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void sendMessage('no')}
                  className="rounded-lg border border-stone-300 bg-white hover:bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void sendMessage('yes')}
                  className="rounded-lg bg-orange-500 hover:bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  {confirmState.awaitingHighValueConfirm
                    ? 'Yes, confirm & place order'
                    : 'Yes, confirm'}
                </button>
              </div>
            </div>
          )}

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-stone-200 bg-white p-3 sm:p-4 flex items-center gap-2"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={streaming}
            placeholder={
              confirmState.awaitingHighValueConfirm
                ? 'Type "yes" for final confirmation above ₹2,000, or request a change...'
                : confirmState.awaitingFirstConfirm
                  ? 'Type "yes" to confirm, or ask to edit your cart...'
                  : 'Ask Genie to search, add, swap, preview, or track an order...'
            }
            className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 disabled:bg-stone-100"
          />
          <button
            type="submit"
            disabled={streaming || !input.trim()}
            className="inline-flex items-center justify-center rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white px-4 py-2.5 text-sm font-semibold transition cursor-pointer"
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>

      {/* Desktop Cart Sidebar */}
      <aside className="hidden lg:block w-80 xl:w-96 shrink-0">{cartPanel}</aside>

      {/* Mobile Cart Drawer */}
      {cartOpenMobile && (
        <div className="lg:hidden fixed inset-0 z-40 flex justify-end bg-black/30">
          <div className="w-80 max-w-[90vw] h-full shadow-xl">{cartPanel}</div>
        </div>
      )}
    </div>
  );
}

