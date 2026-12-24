import { z } from 'zod';
import type { Allergen, Diet, VegType } from '../../shared/constants.js';
import { ALLERGENS } from '../../shared/constants.js';

const AllergenArraySchema = z.array(z.enum(ALLERGENS));

export interface DishSafetyFields {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: unknown;
}

export interface UserSafetyProfile {
  diet: Diet;
  allergens: unknown;
}

export type GuardrailResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'ALLERGEN_DATA_MISSING'
        | 'USER_ALLERGEN_DATA_INVALID'
        | 'DIET_VIOLATION'
        | 'ALLERGEN_VIOLATION';
      message: string;
      details?: Record<string, unknown>;
    };

/**
 * Strictly parses a dish's allergens array.
 * Returns null if data is missing, null, non-array, or contains unknown entries,
 * allowing callers to fail closed.
 */
export function parseDishAllergens(raw: unknown): Allergen[] | null {
  const parsed = AllergenArraySchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}

export function parseUserAllergens(raw: unknown): Allergen[] | null {
  if (raw === null || raw === undefined) {
    return [];
  }
  const parsed = AllergenArraySchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}

/**
 * Enforces diet rules fail-closed:
 * - veg: must be veg_type === 'veg' AND must NOT contain 'egg' in allergens
 * - jain: must be veg_type === 'veg' AND jain_friendly === true AND must NOT contain 'egg' in allergens
 * - eggetarian: must NOT be veg_type === 'nonveg'
 * - nonveg: any veg_type allowed
 */
export function checkDietCompliance(
  dish: DishSafetyFields,
  diet: Diet,
): GuardrailResult {
  const dishAllergens = parseDishAllergens(dish.allergens);
  if (dishAllergens === null) {
    return {
      ok: false,
      code: 'ALLERGEN_DATA_MISSING',
      message: `Cannot verify dietary safety for "${dish.name}" (${dish.id}): allergen data is missing or invalid.`,
      details: { dishId: dish.id },
    };
  }

  const containsEgg = dishAllergens.includes('egg');

  if (diet === 'veg') {
    if (dish.veg_type !== 'veg' || containsEgg) {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `"${dish.name}" is not allowed for a veg profile (veg_type=${dish.veg_type}${containsEgg ? ', contains egg allergen' : ''}).`,
        details: { dishId: dish.id, diet, vegType: dish.veg_type, containsEgg },
      };
    }
    return { ok: true };
  }

  if (diet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly || containsEgg) {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `"${dish.name}" is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}${containsEgg ? ', contains egg allergen' : ''}).`,
        details: {
          dishId: dish.id,
          diet,
          vegType: dish.veg_type,
          jainFriendly: dish.jain_friendly,
          containsEgg,
        },
      };
    }
    return { ok: true };
  }

  if (diet === 'eggetarian') {
    if (dish.veg_type === 'nonveg') {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `"${dish.name}" is non-veg and not allowed for an eggetarian profile.`,
        details: { dishId: dish.id, diet, vegType: dish.veg_type },
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

/**
 * Enforces allergen exclusions fail-closed.
 */
export function checkAllergenCompliance(
  dish: DishSafetyFields,
  userAllergensRaw: unknown,
): GuardrailResult {
  const userAllergens = parseUserAllergens(userAllergensRaw);
  if (userAllergens === null) {
    return {
      ok: false,
      code: 'USER_ALLERGEN_DATA_INVALID',
      message: 'User allergen profile is invalid; blocking order for safety.',
    };
  }

  const dishAllergens = parseDishAllergens(dish.allergens);
  if (dishAllergens === null) {
    return {
      ok: false,
      code: 'ALLERGEN_DATA_MISSING',
      message: `Cannot verify allergens for "${dish.name}" (${dish.id}): allergen data is missing or invalid.`,
      details: { dishId: dish.id },
    };
  }

  const matched = dishAllergens.filter((a) => userAllergens.includes(a));
  if (matched.length > 0) {
    return {
      ok: false,
      code: 'ALLERGEN_VIOLATION',
      message: `"${dish.name}" contains restricted allergen(s): ${matched.join(', ')}.`,
      details: { dishId: dish.id, allergens: matched },
    };
  }

  return { ok: true };
}

/**
 * Combined fail-closed check used in add_to_cart, preview_order, and place_order.
 */
export function checkDishAllowedForUser(
  dish: DishSafetyFields,
  profile: UserSafetyProfile,
): GuardrailResult {
  const dietResult = checkDietCompliance(dish, profile.diet);
  if (!dietResult.ok) {
    return dietResult;
  }
  return checkAllergenCompliance(dish, profile.allergens);
}

