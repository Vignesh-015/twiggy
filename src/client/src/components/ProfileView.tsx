import { useState, type FormEvent } from 'react';
import { Check, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import { ALLERGENS, CITIES, DIETS, type Allergen, type Diet } from '../../../shared/constants';
import { api, ApiError } from '../api';
import type { UserProfile } from '../types';

interface ProfileViewProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  onNewMcpToken: (token: string) => void;
}

export function ProfileView({ user, onUserUpdated, onNewMcpToken }: ProfileViewProps) {
  const [name, setName] = useState(user.name);
  const [address, setAddress] = useState(user.address);
  const [city, setCity] = useState(user.city);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<Allergen[]>(user.allergens);
  const [budget, setBudget] = useState(user.defaultBudget ? String(user.defaultBudget) : '');
  const [saving, setSaving] = useState(false);
  const [regenLoading, setRegenLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggleAllergen(item: Allergen) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const parsedBudget = budget.trim() ? Math.round(Number(budget)) : null;
      const res = await api.updateProfile({
        name,
        address,
        city,
        diet,
        allergens,
        defaultBudget:
          parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
            ? parsedBudget
            : null,
      });
      onUserUpdated(res.user);
      setNotice('Profile saved. Guardrails now enforce your updated preferences.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRegenerate() {
    setRegenLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.regenerateMcpToken();
      onUserUpdated({
        ...user,
        hasMcpToken: true,
        mcpTokenCreatedAt: res.mcpTokenCreatedAt,
      });
      onNewMcpToken(res.mcpToken);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not regenerate MCP token.');
    } finally {
      setRegenLoading(false);
    }
  }

  const mcpEndpoint = `${window.location.origin}/mcp`;

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-6">
      <section className="rounded-2xl twiggy-glass-strong border border-white/80 p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-orange-500" />
          <h2 className="text-lg font-semibold text-stone-900">Safety Profile & Address</h2>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">
              Delivery address
            </label>
            <input
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
            />
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">Diet</label>
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
              >
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                Default budget (₹, optional)
              </label>
              <input
                type="number"
                min={50}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="No default limit"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
              />
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-stone-600 mb-2">
              Allergens to strictly exclude
            </span>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((item) => {
                const active = allergens.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => toggleAllergen(item)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-red-50 border-red-300 text-red-700'
                        : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                    }`}
                  >
                    {active ? '✕ ' : ''}
                    {item}
                  </button>
                );
              })}
            </div>
          </div>

          {notice && (
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-700">
              <Check className="h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white font-medium px-5 py-2 text-sm transition cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </form>
      </section>

      <section className="rounded-2xl twiggy-glass-strong border border-white/80 p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-orange-500" />
          <h2 className="text-lg font-semibold text-stone-900">MCP Bearer Token</h2>
        </div>

        <p className="text-sm text-stone-600">
          Your MCP token is opaque and random. For security, Twiggy stores only its SHA-256 hash—so it is shown{' '}
          <strong>once</strong> at creation or regeneration. Regenerating immediately revokes any previous token.
        </p>

        <div className="rounded-xl bg-stone-50 border border-stone-200 p-4 text-sm space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-stone-500">Status</span>
            <span className="font-medium text-stone-800">
              {user.hasMcpToken ? 'Active (hash stored)' : 'Not generated'}
            </span>
          </div>
          {user.mcpTokenCreatedAt && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-stone-500">Last created</span>
              <span className="font-mono text-xs text-stone-700">
                {new Date(user.mcpTokenCreatedAt).toLocaleString()}
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-stone-500">Endpoint</span>
            <code className="text-xs bg-white border border-stone-200 rounded px-2 py-0.5 text-stone-800">
              {mcpEndpoint}
            </code>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRegenerate}
          disabled={regenLoading}
          className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 disabled:opacity-60 px-4 py-2 text-sm font-medium text-stone-800 transition cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${regenLoading ? 'animate-spin' : ''}`} />
          {regenLoading ? 'Regenerating...' : 'Regenerate MCP Token'}
        </button>

        <div className="rounded-xl bg-stone-900 text-stone-100 p-3.5 text-xs overflow-x-auto">
          <pre>{`Header: Authorization: Bearer <YOUR_MCP_TOKEN>\nTransport: Streamable HTTP\nURL: ${mcpEndpoint}`}</pre>
        </div>
      </section>
    </div>
  );
}

