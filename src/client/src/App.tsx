import { useEffect, useState } from 'react';

interface HealthResponse {
  status: string;
  service: string;
  db: string;
  timestamp: string;
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/health')
      .then(async (res) => {
        const data = (await res.json()) as HealthResponse;
        if (active) setHealth(data);
      })
      .catch(() => {
        if (active) setError('Could not reach /health endpoint.');
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <section className="w-full max-w-md rounded-2xl bg-white border border-stone-200 p-6 shadow-sm space-y-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-orange-600">
            Twiggy Genie
          </p>
          <h1 className="text-2xl font-bold text-stone-900">Phase 1 Scaffold Ready</h1>
          <p className="text-sm text-stone-600">
            Express, Prisma (MySQL/TiDB), React, Vite, and Tailwind are wired together in a single deployable service.
          </p>
        </div>

        <div className="rounded-xl bg-stone-50 border border-stone-200 p-4 text-sm space-y-1">
          <div className="font-medium text-stone-800">Server health check</div>
          {error && <p className="text-red-600">{error}</p>}
          {!error && !health && <p className="text-stone-500">Checking /health...</p>}
          {health && (
            <dl className="grid grid-cols-2 gap-1 text-stone-700">
              <dt className="text-stone-500">Status</dt>
              <dd className="font-mono">{health.status}</dd>
              <dt className="text-stone-500">Database</dt>
              <dd className="font-mono">{health.db}</dd>
            </dl>
          )}
        </div>
      </section>
    </main>
  );
}

