import { useState, type FormEvent } from 'react';
import { ShieldCheck, Sparkles, UtensilsCrossed } from 'lucide-react';
import { ALLERGENS, CITIES, DIETS, type Allergen, type Diet } from '../../../shared/constants';
import { api, ApiError } from '../api';
import type { UserProfile } from '../types';
import { AmbientBackdrop, CUISINE_PHOTOS } from './AmbientBackdrop';

interface AuthViewProps {
  onAuthenticated: (jwt: string, user: UserProfile, oneTimeMcpToken?: string) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState<string>(CITIES[0]);
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [budget, setBudget] = useState('500');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleAllergen(item: Allergen) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.login(email, password);
        onAuthenticated(res.jwt, res.user);
      } else {
        const parsedBudget = budget.trim() ? Number(budget) : null;
        const res = await api.signup({
          email,
          password,
          name,
          address,
          city,
          diet,
          allergens,
          defaultBudget:
            parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
              ? Math.round(parsedBudget)
              : null,
        });
        onAuthenticated(res.jwt, res.user, res.mcpToken);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen relative flex items-center justify-center p-4 sm:p-6">
      <AmbientBackdrop />

      <div className="w-full max-w-5xl grid lg:grid-cols-12 gap-5 items-stretch">
        {/* Matching Food Photo Hero Panel */}
        <section className="lg:col-span-6 rounded-3xl overflow-hidden shadow-lg ring-1 ring-white/70 bg-gradient-to-br from-orange-600 via-amber-500 to-rose-500 text-white p-5 sm:p-7 flex flex-col justify-between gap-5 relative">
          <div className="space-y-3 relative z-10">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/20 px-3 py-1 text-xs font-semibold backdrop-blur-xs">
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI Food Ordering over MCP</span>
            </div>
            <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight">
              Crave freely.
              <br />
              Order safely.
            </h1>
            <p className="text-sm text-white/90 max-w-md leading-relaxed">
              Twiggy Genie checks your diet, allergens, budget, and open hours in server code—and never places an order without your explicit preview confirmation.
            </p>
          </div>

          {/* 8 Local Cuisine Photo Collage */}
          <div className="space-y-1.5 relative z-10">
            <div className="grid grid-cols-4 gap-2">
              {CUISINE_PHOTOS.map((item) => (
                <div
                  key={item.key}
                  className="group relative aspect-[4/3] rounded-xl overflow-hidden ring-2 ring-white/40 shadow-sm"
                >
                  <img
                    src={item.src}
                    alt={`${item.label} (illustrative photo)`}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                  <span className="absolute bottom-1 left-1.5 right-1 text-[10px] font-semibold truncate drop-shadow-xs">
                    {item.emoji} {item.label}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/85 pt-1">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5" />
                Fail-closed allergen & diet guards
              </span>
              <span className="inline-flex items-center gap-1">
                <UtensilsCrossed className="h-3.5 w-3.5" />
                Illustrative cuisine photos
              </span>
            </div>
          </div>
        </section>

        {/* Frosted-Glass Auth Form */}
        <section className="lg:col-span-6 rounded-3xl twiggy-glass-strong border border-white/80 shadow-lg p-6 sm:p-8 flex flex-col justify-center space-y-5">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 text-white flex items-center justify-center shadow-sm">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold tracking-tight text-stone-900">Twiggy Genie</h2>
              <p className="text-xs text-stone-500">
                {mode === 'login' ? 'Sign in to continue ordering' : 'Create your guarded food profile'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 rounded-xl bg-orange-100/70 p-1 text-sm font-medium">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`rounded-lg py-2 transition cursor-pointer ${
                mode === 'login' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`rounded-lg py-2 transition cursor-pointer ${
                mode === 'signup' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
              }`}
            >
              Create account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">Full name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Priya Sharma"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">Email</label>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">Password</label>
                <input
                  required
                  type="password"
                  minLength={mode === 'signup' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'Min 8 characters' : '••••••••'}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
            </div>

            {mode === 'signup' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    Delivery address
                  </label>
                  <input
                    required
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="100 Feet Road, Indiranagar"
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">City</label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full rounded-xl border border-stone-300 px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">Diet</label>
                    <select
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                      className="w-full rounded-xl border border-stone-300 px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
                    >
                      {DIETS.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">
                      Budget (₹)
                    </label>
                    <input
                      type="number"
                      min={50}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder="500"
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                    />
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-medium text-stone-700 mb-1.5">
                    Allergens to block (enforced server-side)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS.map((item) => {
                      const active = allergens.includes(item);
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => toggleAllergen(item)}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                            active
                              ? 'bg-red-50 border-red-300 text-red-700'
                              : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-50'
                          }`}
                        >
                          {item}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {error && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 disabled:opacity-60 text-white font-semibold py-2.5 text-sm shadow-sm transition cursor-pointer"
            >
              {loading
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating account...'
                : mode === 'login'
                  ? 'Sign in'
                  : 'Create account & generate MCP token'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
