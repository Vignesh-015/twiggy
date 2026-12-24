import type {
  CartView,
  ChatMessage,
  ChatSessionSummary,
  OrderView,
  RecommendedDish,
  UserProfile,
} from './types';

const TOKEN_STORAGE_KEY = 'twiggy_jwt';

export function getStoredJwt(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredJwt(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const jwt = token ?? getStoredJwt();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (jwt) {
    headers.Authorization = `Bearer ${jwt}`;
  }

  const res = await fetch(path, { ...options, headers });
  const body = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };

  if (!res.ok) {
    throw new ApiError(
      res.status,
      body.error?.code ?? 'REQUEST_FAILED',
      body.error?.message ?? `Request failed (${res.status})`,
    );
  }

  return body as T;
}

export interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * Reads an SSE stream over fetch() so Authorization headers work without putting JWTs in URLs.
 */
export async function streamSse(
  path: string,
  options: RequestInit,
  onEvent: (evt: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const jwt = getStoredJwt();
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  if (jwt) {
    headers.Authorization = `Bearer ${jwt}`;
  }

  const res = await fetch(path, { ...options, headers, signal });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiError(
      res.status,
      errBody.error?.code ?? 'STREAM_FAILED',
      errBody.error?.message ?? `Stream failed (${res.status})`,
    );
  }

  if (!res.body) {
    throw new ApiError(500, 'NO_STREAM_BODY', 'Browser did not receive a readable stream.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf('\n\n');
    while (sepIndex !== -1) {
      const rawBlock = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      sepIndex = buffer.indexOf('\n\n');

      let event = 'message';
      const dataLines: string[] = [];
      for (const line of rawBlock.split('\n')) {
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          event = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trim());
        }
      }
      if (dataLines.length > 0) {
        const joined = dataLines.join('\n');
        try {
          onEvent({ event, data: JSON.parse(joined) });
        } catch {
          onEvent({ event, data: joined });
        }
      }
    }
  }
}

export const api = {
  signup: (payload: {
    email: string;
    password: string;
    name: string;
    address: string;
    city: string;
    diet: string;
    allergens: string[];
    defaultBudget: number | null;
  }) =>
    apiFetch<{ jwt: string; mcpToken: string; user: UserProfile }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ jwt: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  me: () => apiFetch<{ user: UserProfile }>('/api/auth/me'),

  updateProfile: (payload: Partial<Pick<UserProfile, 'name' | 'address' | 'city' | 'diet' | 'allergens' | 'defaultBudget'>>) =>
    apiFetch<{ user: UserProfile }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  regenerateMcpToken: () =>
    apiFetch<{ mcpToken: string; mcpTokenCreatedAt: string }>('/api/auth/mcp-token/regenerate', {
      method: 'POST',
    }),

  getCart: () => apiFetch<CartView>('/api/cart'),

  getRecommendedDishes: (limit = 16) =>
    apiFetch<{ city: string; diet: string; allergens: string[]; count: number; dishes: RecommendedDish[] }>(
      `/api/restaurants/discover/dishes?limit=${encodeURIComponent(String(limit))}`,
    ),

  updateCartItem: (dishId: string, quantity: number) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),

  removeCartItem: (dishId: string) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'DELETE',
    }),

  clearCart: () => apiFetch<CartView>('/api/cart', { method: 'DELETE' }),

  listOrders: () => apiFetch<{ orders: OrderView[] }>('/api/orders'),

  cancelOrder: (orderId: string, reason?: string) =>
    apiFetch<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  listSessions: () => apiFetch<{ sessions: ChatSessionSummary[] }>('/api/chat/sessions'),

  createSession: () =>
    apiFetch<{ session: ChatSessionSummary; messages: ChatMessage[] }>('/api/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getSession: (id: string) =>
    apiFetch<{ session: ChatSessionSummary; messages: ChatMessage[] }>(
      `/api/chat/sessions/${encodeURIComponent(id)}`,
    ),

  deleteSession: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/chat/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

