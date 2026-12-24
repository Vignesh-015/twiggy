import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  MessageSquare,
  Package,
  Sparkles,
  User,
} from 'lucide-react';
import { api, getStoredJwt, setStoredJwt } from './api';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { AuthView } from './components/AuthView';
import { ChatView } from './components/ChatView';
import { OrdersView } from './components/OrdersView';
import { ProfileView } from './components/ProfileView';
import type { CartView, OrderView, UserProfile } from './types';

type Tab = 'chat' | 'orders' | 'profile';

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [tab, setTab] = useState<Tab>('chat');
  const [cart, setCart] = useState<CartView | null>(null);
  const [lastOrderId, setLastOrderId] = useState<string | null>(null);
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const jwt = getStoredJwt();
    if (!jwt) {
      setBooting(false);
      return;
    }

    Promise.all([api.me(), api.getCart()])
      .then(([meRes, cartRes]) => {
        setUser(meRes.user);
        setCart(cartRes);
      })
      .catch(() => {
        setStoredJwt(null);
      })
      .finally(() => setBooting(false));
  }, []);

  function handleAuthenticated(
    jwt: string,
    profile: UserProfile,
    newMcpToken?: string,
  ) {
    setStoredJwt(jwt);
    setUser(profile);
    if (newMcpToken) {
      setOneTimeToken(newMcpToken);
    }
    api
      .getCart()
      .then(setCart)
      .catch(() => undefined);
  }

  function handleLogout() {
    setStoredJwt(null);
    setUser(null);
    setCart(null);
    setTab('chat');
    setOneTimeToken(null);
  }

  function handleOrderPlaced(order: OrderView) {
    setLastOrderId(order.id);
    // Clear cart state immediately AND re-fetch from server so the Live Cart panel
    // can never remain stuck showing items from a completed order.
    setCart({
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      profile_budget: user?.defaultBudget ?? null,
      budget_exceeded: false,
      requires_high_value_confirm: false,
      has_safety_issues: false,
      safety_issues: [],
    });
    api
      .getCart()
      .then(setCart)
      .catch(() => undefined);
  }

  function handleTrackOrder(orderId: string) {
    setLastOrderId(orderId);
    setTab('orders');
  }

  function handleTabChange(nextTab: Tab) {
    setTab(nextTab);
    if (nextTab === 'chat' && user) {
      api
        .getCart()
        .then(setCart)
        .catch(() => undefined);
    }
  }

  async function handleCopyToken() {
    if (!oneTimeToken) return;
    try {
      await navigator.clipboard.writeText(oneTimeToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-stone-600 relative">
        <AmbientBackdrop />
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  const navItems: Array<{ id: Tab; label: string; icon: typeof MessageSquare }> = [
    { id: 'chat', label: 'Genie Chat', icon: MessageSquare },
    { id: 'orders', label: 'Orders', icon: Package },
    { id: 'profile', label: 'Profile & MCP', icon: User },
  ];

  return (
    <div className="h-screen flex flex-col relative overflow-hidden">
      <AmbientBackdrop />
      {/* Top Navbar */}
      <header className="shrink-0 twiggy-glass-strong border-b border-white/70 px-3 sm:px-5 h-14 flex items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-xl bg-orange-500 text-white flex items-center justify-center shrink-0">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="font-bold text-stone-900 tracking-tight truncate">
            Twiggy Genie
          </span>
          <div className="hidden md:flex items-center gap-1.5 ml-2">
            <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              {user.diet}
            </span>
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-600">
              {user.city}
            </span>
            {user.allergens.length > 0 && (
              <span className="rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-[11px] text-red-700">
                no {user.allergens.join(', ')}
              </span>
            )}
          </div>
        </div>

        <nav className="flex items-center gap-1">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => handleTabChange(id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 sm:px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                tab === id
                  ? 'bg-orange-100 text-orange-800'
                  : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={handleLogout}
            className="ml-1 inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer"
            title="Sign out"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </nav>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {tab === 'chat' && (
          <ChatView
            user={user}
            cart={cart}
            onCartUpdated={setCart}
            onOrderPlaced={handleOrderPlaced}
            onTrackOrder={handleTrackOrder}
          />
        )}
        {tab === 'orders' && (
          <div className="flex-1 overflow-y-auto">
            <OrdersView highlightOrderId={lastOrderId} />
          </div>
        )}
        {tab === 'profile' && (
          <div className="flex-1 overflow-y-auto">
            <ProfileView
              user={user}
              onUserUpdated={setUser}
              onNewMcpToken={(tok) => setOneTimeToken(tok)}
            />
          </div>
        )}
      </main>

      {/* One-time MCP Token Modal */}
      {oneTimeToken && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-stone-200 p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-stone-900">
              <KeyRound className="h-5 w-5 text-orange-500" />
              <h3 className="text-lg font-semibold">Save Your MCP Bearer Token</h3>
            </div>
            <p className="text-sm text-stone-600">
              This token is shown <strong>only once</strong>. We store only its SHA-256 hash. Copy it now if you want to connect MCP Inspector or Claude Desktop.
            </p>
            <div className="rounded-xl bg-stone-900 text-stone-100 p-3 font-mono text-xs break-all">
              {oneTimeToken}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleCopyToken()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 px-3.5 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy token
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOneTimeToken(null);
                  setCopied(false);
                }}
                className="rounded-xl bg-orange-500 hover:bg-orange-600 text-white px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                I saved it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
