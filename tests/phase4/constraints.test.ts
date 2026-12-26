import { describe, expect, it } from 'vitest';
import {
  registerSessionConstraintGrant,
  resolveSessionConstraintGrant,
  revokeSessionConstraintGrant,
} from '../../src/server/agent/constraint-registry.js';
import {
  applySessionConstraints,
  extractChatConstraints,
  tightenDiet,
} from '../../src/server/agent/constraints.js';

describe('chat-stated diet & allergen constraint extractor', () => {
  it('parses exact audit message: vegetarian + allergic to peanuts', () => {
    const res = extractChatConstraints(
      "I'm vegetarian and allergic to peanuts. Order me Peanut Chikki or chicken biryani.",
    );
    expect(res.diet).toBe('veg');
    expect(res.allergens).toContain('peanut');
    expect(res.allergens).not.toContain('tree_nut');
    expect(res.unclearRestriction).toBe(false);
  });

  it('detects all 7 allergens with plurals and common synonyms', () => {
    expect(extractChatConstraints('no peanuts, groundnuts please').allergens).toEqual(['peanut']);
    expect(extractChatConstraints('avoid almonds and cashews').allergens).toEqual(['tree_nut']);
    expect(extractChatConstraints('I am lactose intolerant, no paneer or ghee').allergens).toEqual(['dairy']);
    expect(extractChatConstraints('egg-free please, without eggs').allergens).toEqual(['egg']);
    expect(extractChatConstraints('celiac, gluten free, no wheat').allergens).toEqual(['gluten']);
    expect(extractChatConstraints('allergic to prawns and shrimp').allergens).toEqual(['shellfish']);
    expect(extractChatConstraints('no soya, soy sauce, or tofu').allergens).toEqual(['soy']);
    expect(extractChatConstraints('avoid tree nuts, milk, eggs, wheat, crab, soy, peanuts').allergens.sort()).toEqual([
      'dairy',
      'egg',
      'gluten',
      'peanut',
      'shellfish',
      'soy',
      'tree_nut',
    ]);
  });

  it('handles negations without falsely tightening diet or allergens', () => {
    expect(extractChatConstraints("I'm not vegetarian, give me chicken").diet).toBeNull();
    expect(extractChatConstraints('I eat non-veg food').diet).toBeNull();
    expect(extractChatConstraints('I am nonveg and not jain').diet).toBeNull();
    expect(extractChatConstraints('order veg biryani please').diet).toBeNull();
    expect(extractChatConstraints("I'm veg, order veg biryani").diet).toBe('veg');

    expect(extractChatConstraints("I'm not allergic to peanuts").allergens).toEqual([]);
    expect(extractChatConstraints('I have no peanut allergy').allergens).toEqual([]);
    expect(extractChatConstraints("I'm not dairy-free").allergens).toEqual([]);
  });

  it('flags unclear or hedged restrictions so Genie pauses and asks', () => {
    expect(extractChatConstraints('I have allergies, order lunch').unclearRestriction).toBe(true);
    expect(extractChatConstraints('maybe no peanuts?').unclearRestriction).toBe(true);
    expect(extractChatConstraints("I'm allergic to kiwi").unclearRestriction).toBe(true);
    expect(extractChatConstraints('allergy-friendly meal').unclearRestriction).toBe(true);
  });

  it('only tightens profile constraints, never loosens them', () => {
    expect(tightenDiet('veg', 'nonveg')).toBe('veg');
    expect(tightenDiet('veg', 'eggetarian')).toBe('veg');
    expect(tightenDiet('jain', 'veg')).toBe('jain');
    expect(tightenDiet('nonveg', 'veg')).toBe('veg');
    expect(tightenDiet('veg', 'jain')).toBe('jain');

    const merged = applySessionConstraints(
      { diet: 'veg' as const, allergens: ['dairy'] },
      { diet: 'nonveg', allergens: ['peanut'] },
    );
    expect(merged.diet).toBe('veg');
    expect(merged.allergens).toEqual(['dairy', 'peanut']);
  });

  it('validates server-only constraint grants strictly by user and expiry', () => {
    const token = registerSessionConstraintGrant({
      userId: 'user-a',
      sessionId: 'sess-1',
      diet: 'veg',
      allergens: ['peanut'],
      ttlMs: 5000,
    });

    expect(resolveSessionConstraintGrant('forged-token-123456789012345678901234567890', 'user-a')).toBeNull();
    expect(resolveSessionConstraintGrant(token, 'user-b')).toBeNull();
    expect(resolveSessionConstraintGrant(token, 'user-a')?.diet).toBe('veg');

    revokeSessionConstraintGrant(token);
    expect(resolveSessionConstraintGrant(token, 'user-a')).toBeNull();
  });
});

