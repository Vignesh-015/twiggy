import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  getSupportedCitiesMessage,
  isAllCitiesQuery,
  normalizeCityInput,
  normalizeCuisineInput,
  normalizeWhitespaceLower,
} from '../../shared/catalog-match.js';
import {
  CANCELLABLE_STATUSES,
  CONFIRMATION_TTL_MINUTES,
  HIGH_VALUE_THRESHOLD_INR,
  type Diet,
  type OrderStatus,
  type VegType,
} from '../../shared/constants.js';
import { sanitizeCatalogText } from '../../shared/sanitize.js';
import { isRestaurantOpenNow, systemClock, type Clock } from '../../shared/time.js';
import { AppError } from '../utils/errors.js';
import { estimateDeliveryEtaMinutes, haversineDistanceKm } from '../utils/geo.js';
import {
  checkDishAllowedForUser,
  parseDishAllergens,
  parseUserAllergens,
} from '../utils/guardrails.js';
import {
  computeInitialNextStatusAt,
  isOrderCancellable,
  STATUS_SEQUENCE,
  syncOrderStatus,
} from './order-simulator.js';

export interface AuthUserContext {
  id: string;
  email: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  city: string;
  diet: Diet;
  allergens: unknown;
  defaultBudget: number | null;
}

export interface CommerceDeps {
  prisma: PrismaClient;
  clock?: Clock;
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  query?: string;
  veg?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  openOnly?: boolean;
  limit?: number;
}

export interface GetMenuInput {
  restaurantId: string;
  safeOnly?: boolean;
  vegType?: VegType;
  jainFriendly?: boolean;
  maxPrice?: number;
  maxSpice?: number;
  query?: string;
}

export interface AddToCartInput {
  dishId: string;
  quantity: number;
  mode?: 'add' | 'set';
  remove?: boolean;
  replaceCart?: boolean;
}

export interface PreviewOrderInput {
  max_total?: number;
}

export interface PlaceOrderInput {
  confirmationId?: string;
  confirmationToken?: string;
  highValueConfirmed?: boolean;
  budgetOverrideConfirmed?: boolean;
}

/**
 * Resolves the confirmation ID/token when either or both alias fields are supplied.
 * Requires at least one non-empty value and rejects if both are provided and differ.
 */
export function resolveConfirmationId(
  values: Array<string | undefined | null>,
): string {
  const nonEmpty = values
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v.length > 0);

  if (nonEmpty.length === 0) {
    throw new AppError(
      400,
      'CONFIRMATION_MISSING',
      'A confirmation_id (or confirmation_token) from preview_order is required before placing an order.',
    );
  }

  const unique = [...new Set(nonEmpty)];
  if (unique.length > 1) {
    throw new AppError(
      400,
      'CONFIRMATION_MISMATCH',
      'Conflicting confirmation identifiers were provided. confirmation_id and confirmation_token must match.',
    );
  }

  return unique[0]!;
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>,
): string {
  const canonical = [...items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((item) => `${item.dishId}:${item.quantity}:${item.unitPrice}`)
    .join('|');
  return crypto
    .createHash('sha256')
    .update(`${restaurantId}::${canonical}`, 'utf8')
    .digest('hex');
}

function normalizeCity(raw: string): string {
  return normalizeCityInput(raw) ?? raw.trim();
}

export function serializeRestaurant(
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    lat: number;
    lng: number;
    rating: number;
    open_hours: string;
    is_open: boolean;
    price_band: number;
  },
  user: { lat: number; lng: number },
  minPrepMinutes: number,
  clock: Clock,
  options?: { sanitizeText?: boolean },
) {
  const distanceKm = haversineDistanceKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const etaMinutes = estimateDeliveryEtaMinutes(minPrepMinutes, distanceKm);
  const isOpenNow = isRestaurantOpenNow(restaurant, clock);
  return {
    id: restaurant.id,
    name: options?.sanitizeText ? sanitizeCatalogText(restaurant.name, 120) : restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    description: sanitizeCatalogText(restaurant.description, 240),
    lat: restaurant.lat,
    lng: restaurant.lng,
    rating: restaurant.rating,
    open_hours: restaurant.open_hours,
    is_open: restaurant.is_open,
    is_open_now: isOpenNow,
    price_band: restaurant.price_band,
    distance_km: distanceKm,
    eta_minutes: etaMinutes,
  };
}

export async function searchRestaurants(
  deps: CommerceDeps,
  user: AuthUserContext,
  input: SearchRestaurantsInput,
) {
  const clock = deps.clock ?? systemClock;
  const where: Record<string, unknown> = {};

  let requestedCity: string;
  if (input.city !== undefined && input.city.trim().length > 0) {
    if (isAllCitiesQuery(input.city)) {
      requestedCity = 'all';
    } else {
      const canonicalCity = normalizeCityInput(input.city);
      if (!canonicalCity) {
        throw new AppError(400, 'UNKNOWN_CITY', `${getSupportedCitiesMessage()} Received "${input.city.trim()}".`, {
          city: input.city,
        });
      }
      requestedCity = canonicalCity;
    }
  } else {
    requestedCity = normalizeCityInput(user.city) ?? user.city.trim();
  }

  if (requestedCity !== 'all') {
    where.city = requestedCity;
  }

  // Normalize cuisine ignoring case/spaces; also filter in JS below so TiDB
  // binary collations can never break case-insensitive cuisine matching.
  const rawCuisine = input.cuisine?.trim();
  const hasCuisineFilter = Boolean(rawCuisine);
  const canonicalCuisine = rawCuisine ? normalizeCuisineInput(rawCuisine) : null;
  const cuisineKey = rawCuisine ? normalizeWhitespaceLower(rawCuisine) : '';
  if (canonicalCuisine) {
    where.cuisine = canonicalCuisine;
  }

  if (input.minRating !== undefined) {
    where.rating = { gte: input.minRating };
  }

  const q = input.query ? normalizeWhitespaceLower(input.query) : '';
  const hasQuery = q.length > 0;

  const restaurants = await deps.prisma.restaurant.findMany({
    where,
    include: {
      dishes: {
        select: {
          id: true,
          name: true,
          veg_type: true,
          jain_friendly: true,
          spice_level: true,
          allergens: true,
          price: true,
          prep_minutes: true,
          rating: true,
        },
      },
    },
    orderBy: [{ rating: 'desc' }, { id: 'asc' }],
  });

  const userSafetyProfile = { diet: user.diet, allergens: user.allergens };
  let totalBlockedDishMatches = 0;

  const results = restaurants
    .map((r) => {
      // JS-level case-insensitive checks keep behavior identical on MySQL AND TiDB
      if (requestedCity !== 'all' && normalizeWhitespaceLower(r.city) !== normalizeWhitespaceLower(requestedCity)) {
        return null;
      }
      if (hasCuisineFilter && normalizeWhitespaceLower(r.cuisine) !== (canonicalCuisine ? normalizeWhitespaceLower(canonicalCuisine) : cuisineKey)) {
        return null;
      }

      const restaurantMatchesQuery =
        hasQuery &&
        (normalizeWhitespaceLower(r.name).includes(q) ||
          normalizeWhitespaceLower(r.cuisine).includes(q));

      const filteredDishes = r.dishes.filter((d) => {
        if (input.veg && d.veg_type !== 'veg') return false;
        if (input.maxPrice !== undefined && d.price > input.maxPrice) return false;
        return true;
      });

      const safeDishes = filteredDishes.filter((d) =>
        checkDishAllowedForUser(d, userSafetyProfile).ok,
      );

      const safeDishQueryMatches = hasQuery
        ? safeDishes
            .filter((d) => normalizeWhitespaceLower(d.name).includes(q))
            .sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id))
        : [];

      const blockedDishQueryMatches = hasQuery
        ? filteredDishes.filter(
            (d) =>
              normalizeWhitespaceLower(d.name).includes(q) &&
              !checkDishAllowedForUser(d, userSafetyProfile).ok,
          )
        : [];

      if (hasQuery && !restaurantMatchesQuery && safeDishQueryMatches.length === 0) {
        if (blockedDishQueryMatches.length > 0) {
          totalBlockedDishMatches += blockedDishQueryMatches.length;
        }
        return null;
      }

      if (!hasQuery && (input.veg || input.maxPrice !== undefined) && safeDishes.length === 0) {
        return null;
      }

      const pool =
        safeDishQueryMatches.length > 0
          ? safeDishQueryMatches
          : safeDishes.length > 0
            ? safeDishes
            : r.dishes;
      const minPrep =
        pool.length > 0 ? Math.min(...pool.map((d) => d.prep_minutes)) : 20;
      const minPrice =
        pool.length > 0 ? Math.min(...pool.map((d) => d.price)) : null;

      const base = serializeRestaurant(r, user, minPrep, clock, { sanitizeText: true });
      if (input.openOnly && !base.is_open_now) {
        return null;
      }
      if (input.maxEtaMinutes !== undefined && base.eta_minutes > input.maxEtaMinutes) {
        return null;
      }

      const matchingDishes = (hasQuery ? safeDishQueryMatches : safeDishes.slice(0, 0))
        .slice(0, 5)
        .map((d) => ({
          id: d.id,
          name: sanitizeCatalogText(d.name, 160),
          price: d.price,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          spice_level: d.spice_level,
          prep_minutes: d.prep_minutes,
          rating: d.rating,
          allergens: parseDishAllergens(d.allergens),
        }));

      totalBlockedDishMatches += blockedDishQueryMatches.length;

      return {
        ...base,
        min_dish_price: minPrice,
        matching_dish_count: hasQuery ? safeDishQueryMatches.length : safeDishes.length,
        ...(hasQuery
          ? {
              matching_dishes: matchingDishes,
              blocked_matching_dish_count: blockedDishQueryMatches.length,
            }
          : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, Math.min(Math.max(input.limit ?? 20, 1), 50));

  return {
    city: requestedCity || 'all',
    count: results.length,
    ...(hasQuery && totalBlockedDishMatches > 0
      ? { blocked_matching_dish_count: totalBlockedDishMatches }
      : {}),
    restaurants: results,
  };
}

export async function getRestaurantMenu(
  deps: CommerceDeps,
  user: AuthUserContext,
  input: GetMenuInput,
) {
  const clock = deps.clock ?? systemClock;
  const restaurant = await deps.prisma.restaurant.findUnique({
    where: { id: input.restaurantId.trim() },
    include: {
      dishes: {
        orderBy: [{ rating: 'desc' }, { price: 'asc' }, { id: 'asc' }],
      },
    },
  });

  if (!restaurant) {
    throw new AppError(
      404,
      'RESTAURANT_NOT_FOUND',
      `Restaurant "${input.restaurantId}" was not found.`,
      { restaurantId: input.restaurantId },
    );
  }

  const minPrep =
    restaurant.dishes.length > 0
      ? Math.min(...restaurant.dishes.map((d) => d.prep_minutes))
      : 20;
  const restaurantInfo = serializeRestaurant(restaurant, user, minPrep, clock, {
    sanitizeText: true,
  });

  const q = input.query ? normalizeWhitespaceLower(input.query) : '';
  const dishes = restaurant.dishes
    .map((d) => {
      const safety = checkDishAllowedForUser(d, {
        diet: user.diet,
        allergens: user.allergens,
      });
      const parsedAllergens = parseDishAllergens(d.allergens);
      return {
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: sanitizeCatalogText(d.name, 160),
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: parsedAllergens,
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
        safe_for_user: safety.ok,
        blocked_reason: safety.ok ? null : safety.code,
      };
    })
    .filter((d) => {
      if (input.safeOnly && !d.safe_for_user) return false;
      if (input.vegType && d.veg_type !== input.vegType) return false;
      if (input.jainFriendly !== undefined && d.jain_friendly !== input.jainFriendly) {
        return false;
      }
      if (input.maxPrice !== undefined && d.price > input.maxPrice) return false;
      if (input.maxSpice !== undefined && d.spice_level > input.maxSpice) return false;
      if (q && !normalizeWhitespaceLower(d.name).includes(q)) return false;
      return true;
    });

  return {
    restaurant: restaurantInfo,
    dish_count: dishes.length,
    dishes,
  };
}

export async function invalidatePendingConfirmations(
  prisma: PrismaClient,
  userId: string,
  clock: Clock,
): Promise<void> {
  await prisma.$transaction([
    prisma.orderConfirmation.updateMany({
      where: {
        userId,
        usedAt: null,
        cancelledAt: null,
      },
      data: {
        cancelledAt: clock(),
      },
    }),
    prisma.chatSession.updateMany({
      where: {
        userId,
        OR: [
          { pendingConfirmationToken: { not: null } },
          { awaitingFirstConfirm: true },
          { awaitingHighValueConfirm: true },
          { firstConfirmDone: true },
          { highValueConfirmDone: true },
          { budgetOverrideDone: true },
        ],
      },
      data: {
        pendingConfirmationToken: null,
        pendingMaxTotal: null,
        awaitingFirstConfirm: false,
        awaitingHighValueConfirm: false,
        firstConfirmDone: false,
        highValueConfirmDone: false,
        budgetOverrideDone: false,
      },
    }),
  ]);
}

/**
 * Returns a diverse list of safe dishes from open restaurants in the user's city,
 * strictly filtered by the user's diet and allergens (fail closed).
 */
export async function getRecommendedDishes(
  deps: CommerceDeps,
  user: AuthUserContext,
  limit = 16,
) {
  const clock = deps.clock ?? systemClock;
  const maxItems = Math.min(Math.max(limit, 1), 30);
  const city = normalizeCity(user.city);

  const restaurants = await deps.prisma.restaurant.findMany({
    where: { city, is_open: true },
    include: {
      dishes: {
        orderBy: [{ rating: 'desc' }, { price: 'asc' }],
      },
    },
    orderBy: [{ rating: 'desc' }, { id: 'asc' }],
  });

  const profile = { diet: user.diet, allergens: user.allergens };
  const picked: Array<{
    dish_id: string;
    name: string;
    price: number;
    rating: number;
    veg_type: VegType;
    jain_friendly: boolean;
    spice_level: number;
    prep_minutes: number;
    restaurant_id: string;
    restaurant_name: string;
    cuisine: string;
    city: string;
    eta_minutes: number;
  }> = [];

  const seenNames = new Set<string>();
  const openRestaurants = restaurants.filter((r) => isRestaurantOpenNow(r, clock));
  // Prefer open restaurants now; fall back gracefully to is_open=true catalog if late night IST
  const poolRestaurants = openRestaurants.length > 0 ? openRestaurants : restaurants;

  // Round-robin across restaurants for cuisine & dish variety
  const safeByRestaurant = poolRestaurants.map((r) => ({
    restaurant: r,
    eta: estimateDeliveryEtaMinutes(
      r.dishes[0]?.prep_minutes ?? 15,
      haversineDistanceKm(user.lat, user.lng, r.lat, r.lng),
    ),
    dishes: r.dishes.filter((d) => checkDishAllowedForUser(d, profile).ok),
  }));

  let round = 0;
  while (picked.length < maxItems && round < 10) {
    let addedInRound = false;
    for (const entry of safeByRestaurant) {
      if (picked.length >= maxItems) break;
      const dish = entry.dishes[round];
      if (!dish) continue;
      const baseName = dish.name.replace(/\s*\((Regular|Large|Combo|Special)\)$/i, '').trim().toLowerCase();
      if (seenNames.has(baseName) && round < 4) continue;
      seenNames.add(baseName);
      addedInRound = true;
      picked.push({
        dish_id: dish.id,
        name: sanitizeCatalogText(dish.name, 120),
        price: dish.price,
        rating: dish.rating,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        prep_minutes: dish.prep_minutes,
        restaurant_id: entry.restaurant.id,
        restaurant_name: sanitizeCatalogText(entry.restaurant.name, 100),
        cuisine: entry.restaurant.cuisine,
        city: entry.restaurant.city,
        eta_minutes: estimateDeliveryEtaMinutes(
          dish.prep_minutes,
          haversineDistanceKm(user.lat, user.lng, entry.restaurant.lat, entry.restaurant.lng),
        ),
      });
    }
    if (!addedInRound) break;
    round++;
  }

  return {
    city,
    diet: user.diet,
    allergens: parseUserAllergens(user.allergens) ?? [],
    count: picked.length,
    dishes: picked,
  };
}

export async function getCartView(deps: CommerceDeps, user: AuthUserContext) {
  const clock = deps.clock ?? systemClock;
  const cart = await deps.prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { dishId: 'asc' },
      },
    },
  });

  if (!cart || !cart.restaurant || cart.items.length === 0) {
    return {
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      profile_budget: user.defaultBudget,
      budget_exceeded: false,
      requires_high_value_confirm: false,
      has_safety_issues: false,
      safety_issues: [] as Array<{ dishId: string; code: string; message: string }>,
    };
  }

  const safetyIssues: Array<{ dishId: string; code: string; message: string }> = [];
  const items = cart.items.map((ci) => {
    const check = checkDishAllowedForUser(ci.dish, {
      diet: user.diet,
      allergens: user.allergens,
    });
    if (!check.ok) {
      safetyIssues.push({ dishId: ci.dish.id, code: check.code, message: check.message });
    }
    return {
      dish_id: ci.dish.id,
      name: sanitizeCatalogText(ci.dish.name, 160),
      unit_price: ci.dish.price,
      quantity: ci.quantity,
      line_total: ci.dish.price * ci.quantity,
      veg_type: ci.dish.veg_type,
      jain_friendly: ci.dish.jain_friendly,
      spice_level: ci.dish.spice_level,
      allergens: parseDishAllergens(ci.dish.allergens),
      prep_minutes: ci.dish.prep_minutes,
      safe_for_user: check.ok,
    };
  });

  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const deliveryFee = 0;
  const total = subtotal + deliveryFee;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const restaurantInfo = serializeRestaurant(cart.restaurant, user, maxPrep, clock, {
    sanitizeText: true,
  });

  return {
    restaurant: restaurantInfo,
    items,
    item_count: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    delivery_fee: deliveryFee,
    total,
    eta_minutes: restaurantInfo.eta_minutes,
    profile_budget: user.defaultBudget,
    budget_exceeded: user.defaultBudget !== null && total > user.defaultBudget,
    requires_high_value_confirm: total > HIGH_VALUE_THRESHOLD_INR,
    has_safety_issues: safetyIssues.length > 0,
    safety_issues: safetyIssues,
  };
}

export async function addToCart(
  deps: CommerceDeps,
  user: AuthUserContext,
  input: AddToCartInput,
) {
  const clock = deps.clock ?? systemClock;
  const mode = input.mode ?? 'add';
  const shouldRemove = Boolean(input.remove) || input.quantity === 0;

  if (!shouldRemove && (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50)) {
    throw new AppError(
      400,
      'INVALID_QUANTITY',
      'Quantity must be an integer between 0 and 50.',
    );
  }

  const dish = await deps.prisma.dish.findUnique({
    where: { id: input.dishId.trim() },
    include: { restaurant: true },
  });

  if (!dish) {
    throw new AppError(404, 'DISH_NOT_FOUND', `Dish "${input.dishId}" was not found.`);
  }

  if (shouldRemove) {
    const cart = await deps.prisma.cart.findUnique({ where: { userId: user.id } });
    if (cart) {
      await deps.prisma.cartItem.deleteMany({
        where: { cartId: cart.id, dishId: dish.id },
      });
      const remaining = await deps.prisma.cartItem.count({ where: { cartId: cart.id } });
      if (remaining === 0) {
        await deps.prisma.cart.update({
          where: { id: cart.id },
          data: { restaurantId: null },
        });
      }
      await invalidatePendingConfirmations(deps.prisma, user.id, clock);
    }
    return getCartView(deps, user);
  }

  // Enforce open restaurant (both DB is_open and IST open_hours)
  if (!isRestaurantOpenNow(dish.restaurant, clock)) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      `"${dish.restaurant.name}" (${dish.restaurant.id}) is currently closed (is_open=${dish.restaurant.is_open}, open_hours=${dish.restaurant.open_hours} IST).`,
      {
        restaurantId: dish.restaurant.id,
        is_open: dish.restaurant.is_open,
        open_hours: dish.restaurant.open_hours,
      },
    );
  }

  // Fail-closed diet and allergen guardrails
  const safety = checkDishAllowedForUser(dish, {
    diet: user.diet,
    allergens: user.allergens,
  });
  if (!safety.ok) {
    throw new AppError(422, safety.code, safety.message, safety.details);
  }

  await deps.prisma.$transaction(async (tx) => {
    let cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: { items: true },
    });

    if (!cart) {
      cart = await tx.cart.create({
        data: { userId: user.id, restaurantId: dish.restaurant_id },
        include: { items: true },
      });
    } else if (
      cart.restaurantId &&
      cart.restaurantId !== dish.restaurant_id &&
      cart.items.length > 0
    ) {
      if (!input.replaceCart) {
        throw new AppError(
          409,
          'CART_RESTAURANT_CONFLICT',
          `Your cart already contains items from restaurant ${cart.restaurantId}. Pass replaceCart=true to clear it and switch to ${dish.restaurant_id}.`,
          { currentRestaurantId: cart.restaurantId, requestedRestaurantId: dish.restaurant_id },
        );
      }
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurant_id },
      });
    } else if (!cart.restaurantId) {
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurant_id },
      });
    }

    const existing = await tx.cartItem.findUnique({
      where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
    });

    const nextQty = mode === 'set' ? input.quantity : (existing?.quantity ?? 0) + input.quantity;
    if (nextQty > 50) {
      throw new AppError(
        400,
        'INVALID_QUANTITY',
        'Maximum quantity per dish is 50.',
      );
    }

    if (nextQty <= 0) {
      if (existing) {
        await tx.cartItem.delete({ where: { id: existing.id } });
      }
    } else if (existing) {
      await tx.cartItem.update({
        where: { id: existing.id },
        data: { quantity: nextQty },
      });
    } else {
      await tx.cartItem.create({
        data: { cartId: cart.id, dishId: dish.id, quantity: nextQty },
      });
    }

    const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });
    if (remaining === 0) {
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
    }

    // Any cart edit cancels pending confirmations AND resets chat session confirmation locks
    // so stale previews can never be placed after +/- or remove edits.
    await tx.orderConfirmation.updateMany({
      where: { userId: user.id, usedAt: null, cancelledAt: null },
      data: { cancelledAt: clock() },
    });
    await tx.chatSession.updateMany({
      where: { userId: user.id },
      data: {
        pendingConfirmationToken: null,
        pendingMaxTotal: null,
        awaitingFirstConfirm: false,
        awaitingHighValueConfirm: false,
        firstConfirmDone: false,
        highValueConfirmDone: false,
        budgetOverrideDone: false,
      },
    });
  });

  return getCartView(deps, user);
}

export async function clearCart(deps: CommerceDeps, user: AuthUserContext) {
  const clock = deps.clock ?? systemClock;
  const cart = await deps.prisma.cart.findUnique({ where: { userId: user.id } });
  if (cart) {
    await deps.prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
      await tx.orderConfirmation.updateMany({
        where: { userId: user.id, usedAt: null, cancelledAt: null },
        data: { cancelledAt: clock() },
      });
      await tx.chatSession.updateMany({
        where: { userId: user.id },
        data: {
          pendingConfirmationToken: null,
          pendingMaxTotal: null,
          awaitingFirstConfirm: false,
          awaitingHighValueConfirm: false,
          firstConfirmDone: false,
          highValueConfirmDone: false,
          budgetOverrideDone: false,
        },
      });
    });
  }
  return getCartView(deps, user);
}

export async function previewOrder(
  deps: CommerceDeps,
  user: AuthUserContext,
  input: PreviewOrderInput = {},
) {
  const clock = deps.clock ?? systemClock;
  const now = clock();

  const cart = await deps.prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { dishId: 'asc' },
      },
    },
  });

  if (!cart || !cart.restaurant || cart.items.length === 0) {
    throw new AppError(400, 'CART_EMPTY', 'Your cart is empty. Add items before previewing an order.');
  }

  if (!isRestaurantOpenNow(cart.restaurant, clock)) {
    throw new AppError(
      409,
      'RESTAURANT_CLOSED',
      `"${cart.restaurant.name}" (${cart.restaurant.id}) is currently closed (open_hours=${cart.restaurant.open_hours} IST).`,
      {
        restaurantId: cart.restaurant.id,
        is_open: cart.restaurant.is_open,
        open_hours: cart.restaurant.open_hours,
      },
    );
  }

  // Re-verify diet and allergens on EVERY item (fail closed)
  for (const item of cart.items) {
    const safety = checkDishAllowedForUser(item.dish, {
      diet: user.diet,
      allergens: user.allergens,
    });
    if (!safety.ok) {
      throw new AppError(422, safety.code, safety.message, safety.details);
    }
  }

  const lineItems = cart.items.map((item) => ({
    dishId: item.dish.id,
    name: sanitizeCatalogText(item.dish.name, 160),
    unitPrice: item.dish.price,
    quantity: item.quantity,
    lineTotal: item.dish.price * item.quantity,
    prepMinutes: item.dish.prep_minutes,
  }));

  const subtotal = lineItems.reduce((sum, i) => sum + i.lineTotal, 0);
  const deliveryFee = 0;
  const total = subtotal + deliveryFee;
  const maxTotal = input.max_total ?? user.defaultBudget ?? null;
  const budgetExceeded = maxTotal !== null && total > maxTotal;
  const requiresHighValueConfirm = total > HIGH_VALUE_THRESHOLD_INR;
  const cartHash = computeCartHash(cart.restaurant.id, lineItems);
  const token = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MINUTES * 60_000);
  const maxPrep = Math.max(...lineItems.map((i) => i.prepMinutes));
  const restaurantInfo = serializeRestaurant(cart.restaurant, user, maxPrep, clock, {
    sanitizeText: true,
  });

  await deps.prisma.$transaction(async (tx) => {
    await tx.orderConfirmation.updateMany({
      where: { userId: user.id, usedAt: null, cancelledAt: null },
      data: { cancelledAt: now },
    });

    await tx.orderConfirmation.create({
      data: {
        token,
        userId: user.id,
        restaurantId: cart.restaurant!.id,
        cartHash,
        total,
        maxTotal,
        budgetExceeded,
        requiresHighValueConfirm,
        expiresAt,
      },
    });
  });

  return {
    confirmation_id: token,
    confirmation_token: token,
    expires_at: expiresAt.toISOString(),
    ttl_minutes: CONFIRMATION_TTL_MINUTES,
    restaurant: {
      id: restaurantInfo.id,
      name: restaurantInfo.name,
      city: restaurantInfo.city,
      cuisine: restaurantInfo.cuisine,
      is_open_now: restaurantInfo.is_open_now,
      eta_minutes: restaurantInfo.eta_minutes,
    },
    items: lineItems.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      unit_price: i.unitPrice,
      quantity: i.quantity,
      line_total: i.lineTotal,
    })),
    subtotal,
    delivery_fee: deliveryFee,
    total,
    delivery_address: user.address,
    max_total: maxTotal,
    budget_exceeded: budgetExceeded,
    requires_high_value_confirm: requiresHighValueConfirm,
    high_value_threshold: HIGH_VALUE_THRESHOLD_INR,
    user_allergens: parseUserAllergens(user.allergens) ?? [],
    user_diet: user.diet,
  };
}

export async function placeOrder(
  deps: CommerceDeps,
  user: AuthUserContext,
  input: PlaceOrderInput,
) {
  const clock = deps.clock ?? systemClock;
  const now = clock();
  const confirmationToken = resolveConfirmationId([
    input.confirmationId,
    input.confirmationToken,
  ]);

  return deps.prisma.$transaction(async (tx) => {
    const confirmation = await tx.orderConfirmation.findUnique({
      where: { token: confirmationToken },
    });

    if (!confirmation) {
      throw new AppError(
        404,
        'CONFIRMATION_NOT_FOUND',
        'Confirmation token was not found. Call preview_order again.',
      );
    }

    if (confirmation.userId !== user.id) {
      throw new AppError(
        403,
        'CONFIRMATION_USER_MISMATCH',
        'Confirmation token does not belong to this user.',
      );
    }

    if (confirmation.usedAt) {
      throw new AppError(
        409,
        'CONFIRMATION_ALREADY_USED',
        'This confirmation token has already been used.',
      );
    }

    if (confirmation.cancelledAt) {
      throw new AppError(
        409,
        'CONFIRMATION_CANCELLED',
        'This confirmation was invalidated because the cart changed or a new preview was created.',
      );
    }

    if (now.getTime() > confirmation.expiresAt.getTime()) {
      throw new AppError(
        409,
        'CONFIRMATION_EXPIRED',
        'This confirmation token has expired. Call preview_order again.',
      );
    }

    const cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: {
        restaurant: true,
        items: {
          include: { dish: true },
          orderBy: { dishId: 'asc' },
        },
      },
    });

    if (!cart || !cart.restaurant || cart.items.length === 0) {
      throw new AppError(
        409,
        'CART_CHANGED',
        'Your cart is empty or has changed since preview_order.',
      );
    }

    if (!isRestaurantOpenNow(cart.restaurant, clock)) {
      throw new AppError(
        409,
        'RESTAURANT_CLOSED',
        `"${cart.restaurant.name}" (${cart.restaurant.id}) is currently closed.`,
      );
    }

    // Re-check diet & allergens inside the transaction (fail closed)
    for (const item of cart.items) {
      const safety = checkDishAllowedForUser(item.dish, {
        diet: user.diet,
        allergens: user.allergens,
      });
      if (!safety.ok) {
        throw new AppError(422, safety.code, safety.message, safety.details);
      }
    }

    const lineItems = cart.items.map((item) => ({
      dishId: item.dish.id,
      dishName: item.dish.name,
      unitPrice: item.dish.price,
      quantity: item.quantity,
      prepMinutes: item.dish.prep_minutes,
    }));
    const subtotal = lineItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
    const deliveryFee = 0;
    const total = subtotal + deliveryFee;
    const currentHash = computeCartHash(cart.restaurant.id, lineItems);

    if (
      cart.restaurant.id !== confirmation.restaurantId ||
      currentHash !== confirmation.cartHash ||
      total !== confirmation.total
    ) {
      throw new AppError(
        409,
        'CART_CHANGED',
        'Cart contents or total changed since preview_order. Please preview the order again.',
      );
    }

    // Enforce > ₹2,000 second confirmation
    if (confirmation.requiresHighValueConfirm && !input.highValueConfirmed) {
      throw new AppError(
        409,
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `Orders above ₹${HIGH_VALUE_THRESHOLD_INR} require a second explicit confirmation (highValueConfirmed=true).`,
        { total, threshold: HIGH_VALUE_THRESHOLD_INR },
      );
    }

    // Enforce budget acknowledgement when exceeding stored maxTotal / profile defaultBudget
    if (confirmation.budgetExceeded && !input.budgetOverrideConfirmed) {
      throw new AppError(
        409,
        'BUDGET_OVERRIDE_REQUIRED',
        `Order total ₹${total} exceeds the budget of ₹${confirmation.maxTotal}. Explicit budget override acknowledgement is required.`,
        { total, maxTotal: confirmation.maxTotal },
      );
    }

    // Atomic single-use claim prevents concurrent double orders
    const claim = await tx.orderConfirmation.updateMany({
      where: {
        id: confirmation.id,
        userId: user.id,
        usedAt: null,
        cancelledAt: null,
      },
      data: { usedAt: now },
    });

    if (claim.count !== 1) {
      throw new AppError(
        409,
        'CONFIRMATION_ALREADY_USED',
        'This confirmation token was already consumed.',
      );
    }

    const maxPrep = Math.max(...lineItems.map((i) => i.prepMinutes));
    const distanceKm = haversineDistanceKm(
      user.lat,
      user.lng,
      cart.restaurant.lat,
      cart.restaurant.lng,
    );
    const etaMinutes = estimateDeliveryEtaMinutes(maxPrep, distanceKm);

    const order = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: cart.restaurant.id,
        confirmationId: confirmation.id,
        status: 'PLACED',
        subtotal,
        deliveryFee,
        total,
        deliveryAddress: user.address,
        deliveryLat: user.lat,
        deliveryLng: user.lng,
        etaMinutes,
        placedAt: now,
        statusUpdatedAt: now,
        nextStatusAt: computeInitialNextStatusAt(now),
        items: {
          create: lineItems.map((i) => ({
            dishId: i.dishId,
            dishName: i.dishName,
            unitPrice: i.unitPrice,
            quantity: i.quantity,
          })),
        },
      },
      include: {
        items: true,
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
      },
    });

    // Clear the user's cart and any chat confirmation lock atomically
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null },
    });
    await tx.chatSession.updateMany({
      where: { userId: user.id },
      data: {
        pendingConfirmationToken: null,
        pendingMaxTotal: null,
        awaitingFirstConfirm: false,
        awaitingHighValueConfirm: false,
        firstConfirmDone: false,
        highValueConfirmDone: false,
        budgetOverrideDone: false,
      },
    });

    return formatOrder(order);
  });
}

function formatOrder(order: {
  id: string;
  userId: string;
  restaurantId: string;
  status: OrderStatus;
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliveryAddress: string;
  etaMinutes: number;
  placedAt: Date;
  statusUpdatedAt: Date;
  nextStatusAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  items: Array<{
    dishId: string;
    dishName: string;
    unitPrice: number;
    quantity: number;
  }>;
}) {
  return {
    id: order.id,
    restaurant: {
      id: order.restaurant.id,
      name: sanitizeCatalogText(order.restaurant.name, 120),
      city: order.restaurant.city,
      cuisine: order.restaurant.cuisine,
    },
    status: order.status,
    cancellable: isOrderCancellable(order.status),
    cancellable_statuses: [...CANCELLABLE_STATUSES],
    timeline: [...STATUS_SEQUENCE],
    items: order.items.map((item) => ({
      dish_id: item.dishId,
      name: sanitizeCatalogText(item.dishName, 160),
      unit_price: item.unitPrice,
      quantity: item.quantity,
      line_total: item.unitPrice * item.quantity,
    })),
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    total: order.total,
    delivery_address: order.deliveryAddress,
    eta_minutes: order.etaMinutes,
    placed_at: order.placedAt.toISOString(),
    status_updated_at: order.statusUpdatedAt.toISOString(),
    next_status_at: order.nextStatusAt ? order.nextStatusAt.toISOString() : null,
    cancelled_at: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    cancel_reason: order.cancelReason,
  };
}

export async function listUserOrders(deps: CommerceDeps, userId: string) {
  const clock = deps.clock ?? systemClock;
  const orders = await deps.prisma.order.findMany({
    where: { userId },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
    },
    orderBy: { placedAt: 'desc' },
    take: 50,
  });

  const synced = await Promise.all(
    orders.map(async (order) => {
      const next = await syncOrderStatus(deps.prisma, order, clock);
      return formatOrder({
        ...order,
        status: next.status,
        statusUpdatedAt: next.statusUpdatedAt,
        nextStatusAt: next.nextStatusAt,
      });
    }),
  );

  return { orders: synced };
}

export async function trackOrder(
  deps: CommerceDeps,
  userId: string,
  orderId: string,
) {
  const clock = deps.clock ?? systemClock;
  const order = await deps.prisma.order.findFirst({
    where: { id: orderId.trim(), userId },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
    },
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', `Order "${orderId}" was not found.`);
  }

  const next = await syncOrderStatus(deps.prisma, order, clock);
  return formatOrder({
    ...order,
    status: next.status,
    statusUpdatedAt: next.statusUpdatedAt,
    nextStatusAt: next.nextStatusAt,
  });
}

export async function cancelOrder(
  deps: CommerceDeps,
  userId: string,
  orderId: string,
  reason?: string,
) {
  const clock = deps.clock ?? systemClock;
  const now = clock();

  const order = await deps.prisma.order.findFirst({
    where: { id: orderId.trim(), userId },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
    },
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', `Order "${orderId}" was not found.`);
  }

  // Advance status first so orders past ACCEPTED cannot sneak through cancellation
  const current = await syncOrderStatus(deps.prisma, order, clock);
  if (!isOrderCancellable(current.status)) {
    throw new AppError(
      409,
      'ORDER_NOT_CANCELLABLE',
      `Order "${orderId}" is in status ${current.status} and can no longer be cancelled. Cancellation is allowed only in: ${CANCELLABLE_STATUSES.join(', ')}.`,
      { status: current.status, cancellableStatuses: [...CANCELLABLE_STATUSES] },
    );
  }

  const updated = await deps.prisma.order.update({
    where: { id: order.id },
    data: {
      status: 'CANCELLED',
      statusUpdatedAt: now,
      nextStatusAt: null,
      cancelledAt: now,
      cancelReason: reason?.trim().slice(0, 255) || 'Cancelled by user',
    },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
    },
  });

  return formatOrder(updated);
}

