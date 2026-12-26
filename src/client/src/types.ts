import type { Allergen, Diet, OrderStatus } from '../../shared/constants';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  city: string;
  diet: Diet;
  allergens: Allergen[];
  defaultBudget: number | null;
  hasMcpToken: boolean;
  mcpTokenCreatedAt: string | null;
  createdAt: string;
}

export interface RestaurantInfo {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  is_open_now: boolean;
  eta_minutes: number;
  distance_km: number;
}

export interface RecommendedDish {
  dish_id: string;
  name: string;
  price: number;
  rating: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  prep_minutes: number;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  city: string;
  eta_minutes: number;
}

export interface CartItem {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[] | null;
  safe_for_user: boolean;
}

export interface CartView {
  restaurant: RestaurantInfo | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  profile_budget: number | null;
  budget_exceeded: boolean;
  requires_high_value_confirm: boolean;
  has_safety_issues: boolean;
  safety_issues: Array<{ dishId: string; code: string; message: string }>;
}

export interface PreviewCardData {
  confirmation_id?: string;
  confirmation_token: string;
  expires_at: string;
  ttl_minutes: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open_now: boolean;
    eta_minutes: number;
  };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string;
  max_total: number | null;
  budget_exceeded: boolean;
  requires_high_value_confirm: boolean;
  high_value_threshold: number;
}

export interface OrderView {
  id: string;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  status: OrderStatus;
  cancellable: boolean;
  timeline: OrderStatus[];
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  placed_at: string;
  status_updated_at: string;
  next_status_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  errorCode?: string;
  summary?: string;
  durationMs?: number;
}

export interface ChatMessageMeta {
  provider: string;
  model: string;
  latencyMs: number;
  toolCalls: number;
  estimatedCostUsd: number;
  usedFallback?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTrace?: {
    tools: ToolTraceEntry[];
    meta?: ChatMessageMeta;
    previewCard?: PreviewCardData | null;
    orderCard?: OrderView | null;
  } | null;
  createdAt: string;
}

export interface ConfirmationState {
  awaitingFirstConfirm: boolean;
  awaitingHighValueConfirm: boolean;
  unlocked: boolean;
  total: number | null;
  maxTotal: number | null;
  requiresHighValueConfirm: boolean;
  budgetExceeded: boolean;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  awaitingFirstConfirm: boolean;
  awaitingHighValueConfirm: boolean;
  hasPendingConfirmation: boolean;
  pendingMaxTotal: number | null;
  pendingPreview?: {
    total: number;
    maxTotal: number | null;
    requiresHighValueConfirm: boolean;
    budgetExceeded: boolean;
  } | null;
  updatedAt: string;
}
