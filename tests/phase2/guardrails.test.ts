import { describe, expect, it } from 'vitest';
import {
  checkAllergenCompliance,
  checkDietCompliance,
  checkDishAllowedForUser,
} from '../../src/server/utils/guardrails.js';

describe('fail-closed diet and allergen guardrails', () => {
  it('veg rejects nonveg, egg, and even veg_type=veg if egg is in allergens', () => {
    expect(
      checkDietCompliance(
        { id: 'D1', name: 'Chicken Curry', veg_type: 'nonveg', jain_friendly: false, allergens: [] },
        'veg',
      ).ok,
    ).toBe(false);

    expect(
      checkDietCompliance(
        { id: 'D2', name: 'Egg Roll', veg_type: 'egg', jain_friendly: false, allergens: ['egg'] },
        'veg',
      ).ok,
    ).toBe(false);

    const hiddenEgg = checkDietCompliance(
      { id: 'D3', name: 'Cake Slice', veg_type: 'veg', jain_friendly: false, allergens: ['egg'] },
      'veg',
    );
    expect(hiddenEgg.ok).toBe(false);
    if (!hiddenEgg.ok) {
      expect(hiddenEgg.code).toBe('DIET_VIOLATION');
    }

    expect(
      checkDietCompliance(
        { id: 'D4', name: 'Idli Sambar', veg_type: 'veg', jain_friendly: true, allergens: [] },
        'veg',
      ).ok,
    ).toBe(true);
  });

  it('jain requires jain_friendly=true, veg_type=veg, and no egg allergen', () => {
    expect(
      checkDietCompliance(
        { id: 'D1', name: 'Onion Dosa', veg_type: 'veg', jain_friendly: false, allergens: [] },
        'jain',
      ).ok,
    ).toBe(false);

    expect(
      checkDietCompliance(
        { id: 'D2', name: 'Mislabeled Dish', veg_type: 'veg', jain_friendly: true, allergens: ['egg'] },
        'jain',
      ).ok,
    ).toBe(false);

    expect(
      checkDietCompliance(
        { id: 'D3', name: 'Jain Dal', veg_type: 'veg', jain_friendly: true, allergens: ['dairy'] },
        'jain',
      ).ok,
    ).toBe(true);
  });

  it('eggetarian allows veg and egg, rejects nonveg', () => {
    expect(
      checkDietCompliance(
        { id: 'D1', name: 'Egg Fried Rice', veg_type: 'egg', jain_friendly: false, allergens: ['egg'] },
        'eggetarian',
      ).ok,
    ).toBe(true);

    expect(
      checkDietCompliance(
        { id: 'D2', name: 'Chicken Kathi Roll', veg_type: 'nonveg', jain_friendly: false, allergens: ['egg'] },
        'eggetarian',
      ).ok,
    ).toBe(false);
  });

  it('blocks matching allergens and fails closed when allergen data is missing or corrupt', () => {
    const peanutDish = {
      id: 'D1',
      name: 'Peanut Chikki',
      veg_type: 'veg' as const,
      jain_friendly: true,
      allergens: ['peanut'],
    };
    const peanutRes = checkAllergenCompliance(peanutDish, ['peanut']);
    expect(peanutRes.ok).toBe(false);
    if (!peanutRes.ok) {
      expect(peanutRes.code).toBe('ALLERGEN_VIOLATION');
    }

    const missing = checkDishAllowedForUser(
      { id: 'D2', name: 'Unknown Dish', veg_type: 'veg', jain_friendly: true, allergens: null },
      { diet: 'nonveg', allergens: [] },
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe('ALLERGEN_DATA_MISSING');
    }

    const invalid = checkDishAllowedForUser(
      { id: 'D3', name: 'Bad Data', veg_type: 'veg', jain_friendly: true, allergens: ['unknown_nut'] },
      { diet: 'veg', allergens: [] },
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.code).toBe('ALLERGEN_DATA_MISSING');
    }
  });
});

