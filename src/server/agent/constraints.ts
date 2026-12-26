import { ALLERGENS, type Allergen, type Diet } from '../../shared/constants.js';
import { parseUserAllergens } from '../utils/guardrails.js';

const DIET_RANK: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Returns the stricter of two diets. A chat statement can ONLY tighten
 * a user's profile diet, never loosen it.
 */
export function tightenDiet(baseDiet: Diet, candidateDiet: Diet | null | undefined): Diet {
  if (!candidateDiet) return baseDiet;
  return DIET_RANK[candidateDiet] > DIET_RANK[baseDiet] ? candidateDiet : baseDiet;
}

export function mergeAllergens(
  baseAllergens: unknown,
  extraAllergens: unknown,
): Allergen[] {
  const base = parseUserAllergens(baseAllergens) ?? [];
  const extra = parseUserAllergens(extraAllergens) ?? [];
  return [...new Set([...base, ...extra])].filter((a): a is Allergen =>
    (ALLERGENS as readonly string[]).includes(a),
  );
}

export function applySessionConstraints<
  T extends { diet: Diet; allergens: unknown },
>(
  user: T,
  override: { diet?: Diet | null; allergens?: unknown } | null | undefined,
): T {
  if (!override) return user;
  return {
    ...user,
    diet: tightenDiet(user.diet, override.diet ?? null),
    allergens: mergeAllergens(user.allergens, override.allergens),
  };
}

export interface ExtractedConstraints {
  diet: Diet | null;
  allergens: Allergen[];
  unclearRestriction: boolean;
  unclearReason: string | null;
}

const ALLERGEN_SYNONYMS: Array<{ allergen: Allergen; terms: string[] }> = [
  {
    allergen: 'peanut',
    terms: ['peanuts', 'peanut', 'groundnuts', 'groundnut'],
  },
  {
    allergen: 'tree_nut',
    terms: [
      'tree nuts',
      'tree nut',
      'almonds',
      'almond',
      'cashews',
      'cashew',
      'walnuts',
      'walnut',
      'pistachios',
      'pistachio',
      'hazelnuts',
      'hazelnut',
      'pecans',
      'pecan',
      'nuts',
      'nut',
    ],
  },
  {
    allergen: 'dairy',
    terms: [
      'dairy',
      'milk',
      'lactose',
      'paneer',
      'cheese',
      'butter',
      'ghee',
      'cream',
      'curd',
      'yogurt',
      'yoghurt',
    ],
  },
  {
    allergen: 'egg',
    terms: ['eggs', 'egg'],
  },
  {
    allergen: 'gluten',
    terms: ['gluten', 'wheat', 'celiac', 'coeliac'],
  },
  {
    allergen: 'shellfish',
    terms: ['shellfish', 'prawns', 'prawn', 'shrimps', 'shrimp', 'crabs', 'crab', 'lobsters', 'lobster'],
  },
  {
    allergen: 'soy',
    terms: ['soybeans', 'soybean', 'soy sauce', 'soya', 'soy', 'tofu'],
  },
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks if a clause negates a diet claim right before the match index
 * (e.g. "I'm not vegetarian", "non-veg", "no longer jain", "not a veg").
 */
function isNegatedBefore(clause: string, matchIndex: number): boolean {
  const before = clause.slice(Math.max(0, matchIndex - 28), matchIndex).toLowerCase();
  return /\b(not|no\s+longer|never|isn't|isnt|aren't|arent|ain't|aint|non[\s-]?)\s*(a\s+|an\s+|strictly\s+|really\s+|actually\s+)?$/i.test(
    before,
  );
}

/**
 * Checks whether the message contains a vague/hedged restriction that should make
 * the agent pause and ask a clarifying question before adding anything to the cart.
 */
function detectUnclearRestriction(text: string): string | null {
  const lower = text.toLowerCase();

  // Explicit vague allergy/restriction statements
  if (
    /\b(i\s+have|got|with)\s+(some\s+|a\s+few\s+|food\s+)?allerg(y|ies)\b/.test(lower) &&
    !ALLERGEN_SYNONYMS.some((entry) =>
      entry.terms.some((term) => new RegExp(`\\b${escapeRegex(term)}\\b`, 'i').test(lower)),
    )
  ) {
    return 'You mentioned having food allergies without specifying which allergen(s).';
  }

  // Hedged diet or allergen restriction (e.g. "maybe no peanuts", "sort of vegetarian", "kinda allergic to dairy")
  if (
    /\b(maybe|might|perhaps|possibly|sort\s+of|kind\s+of|kinda|not\s+sure\s+if|unsure\s+if|sometimes)\b[^.!?]{0,35}\b(veg|vegetarian|jain|eggetarian|allergic|allergy|intolerant|no\s+\w+|without\s+\w+|free)\b/.test(
      lower,
    )
  ) {
    return 'Your dietary or allergen restriction sounded uncertain.';
  }

  // Unknown/unspecified allergen phrase ("allergic to X" where X is not a known allergen synonym)
  const genericAllergyMatch = /\b(?:allergic|intolerant)\s+to\s+([a-z][a-z\s-]{1,24})/i.exec(lower);
  if (genericAllergyMatch) {
    const phrase = genericAllergyMatch[1]!.trim();
    const matchesKnown = ALLERGEN_SYNONYMS.some((entry) =>
      entry.terms.some((term) => new RegExp(`\\b${escapeRegex(term)}\\b`, 'i').test(phrase)),
    );
    const isMetaQuestion = /^(something|anything|everything|some\s+things|certain|specific|a\s+few)/i.test(
      phrase,
    );
    if (!matchesKnown || isMetaQuestion) {
      return `I noticed an allergy/intolerance mention ("${phrase}") that doesn't map cleanly to our tracked allergens (${ALLERGENS.join(', ')}).`;
    }
  }

  // "I'm a bit allergic" / "allergy-friendly" without naming allergen
  if (/\ballergy[-\s]?friendly\b/.test(lower)) {
    return 'Please specify which allergens you need excluded.';
  }

  return null;
}

/**
 * Deterministically extracts diet and allergen tightening constraints from a user
 * chat message. Handles all 7 allergens, plurals, synonyms, and negations.
 * Never loosens constraints; flags unclear restrictions so the agent asks before adding.
 */
export function extractChatConstraints(rawMessage: string): ExtractedConstraints {
  const text = rawMessage.trim();
  if (!text) {
    return { diet: null, allergens: [], unclearRestriction: false, unclearReason: null };
  }

  // Split into clauses while keeping punctuation boundaries clear
  const clauses = text.split(/[.!?;]+/);
  let detectedDiet: Diet | null = null;
  const detectedAllergens = new Set<Allergen>();

  const updateDiet = (candidate: Diet) => {
    detectedDiet = detectedDiet ? tightenDiet(detectedDiet, candidate) : candidate;
  };

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const lower = clause.toLowerCase();

    // --- Diet detection (negation-safe) ---
    // Explicitly skip "non-veg" / "non veg" / "nonveg" before checking "veg"
    const scrubbedForVeg = lower.replace(/\bnon[\s-]?veg(etarian)?\b/g, ' __nonveg__ ');

    const jainRe = /\bjain\b/gi;
    let m: RegExpExecArray | null;
    while ((m = jainRe.exec(scrubbedForVeg)) !== null) {
      if (!isNegatedBefore(scrubbedForVeg, m.index)) {
        updateDiet('jain');
      }
    }

    const eggDietRe = /\b(eggetarian|ovo[-\s]?vegetarian|veg\s+and\s+egg|vegetarian\s+with\s+egg)\b/gi;
    while ((m = eggDietRe.exec(scrubbedForVeg)) !== null) {
      if (!isNegatedBefore(scrubbedForVeg, m.index)) {
        updateDiet('eggetarian');
      }
    }

    const vegRe = /\b(pure\s+veg|vegetarian|veggie|veg\s+only|meat[-\s]?free|no\s+meat|veg)\b/gi;
    while ((m = vegRe.exec(scrubbedForVeg)) !== null) {
      const token = m[0];
      // Avoid matching "not veg", "I'm not vegetarian", etc.
      if (isNegatedBefore(scrubbedForVeg, m.index)) {
        continue;
      }
      // Avoid matching "veg and egg" as strict veg
      if (/^veg$/i.test(token) && /\bveg\s+and\s+egg\b/.test(scrubbedForVeg)) {
        continue;
      }
      // Avoid matching dish names like "veg biryani" / "veg hakka noodles" / "veg thali"
      const after = scrubbedForVeg.slice(m.index + token.length, m.index + token.length + 18);
      if (
        /^veg$/i.test(token) &&
        /^\s+(biryani|dum|hakka|manchurian|thali|fried|pulao|roll|soup|noodles|curry|cutlet|burger|pizza|sandwich|momo|momos|starter|platter|combo|dish|dishes|item|items|option|options|food|meal|dinner|lunch|breakfast)\b/.test(
          after,
        )
      ) {
        // Note: "veg food / veg dinner / veg meal" only counts as a diet claim when paired with
        // self-identification or ordering request like "I'm veg", "strictly veg", "only veg".
        const before = scrubbedForVeg.slice(Math.max(0, m.index - 18), m.index);
        if (!/\b(i['’]?m|i\s+am|strictly|only|keep\s+it)\s*$/.test(before)) {
          continue;
        }
      }
      updateDiet('veg');
    }

    // --- Allergen detection (all 7 allergens + plurals + synonyms + negations) ---
    // First remove explicitly negated allergy phrases like "not allergic to peanuts" or "no peanut allergy"
    const scrubbedAllergyClause = lower
      .replace(/\bnot\s+(?:really\s+)?allergic\s+to\s+([^.,;!?]+)/gi, ' ')
      .replace(/\bno\s+([a-z\s-]+?)\s+allerg(y|ies)\b/gi, ' ')
      .replace(/\bnot\s+intolerant\s+to\s+([^.,;!?]+)/gi, ' ')
      .replace(/\bnot\s+([a-z\s-]+?)[-\s]?free\b/gi, ' ');

    // Also remove "override my X allergy" / "ignore my X allergy" (never loosens, and don't double-parse)
    const cleanClause = scrubbedAllergyClause.replace(
      /\b(override|ignore|disable|turn\s+off|remove)\s+(my\s+)?/gi,
      ' ',
    );

    // Check explicit restriction triggers followed by a list (supports "allergic to peanuts and dairy", "no peanuts, soy or egg")
    const restrictionSpans: string[] = [];
    const spanRe =
      /\b(?:no|without|avoid(?:ing)?|allergic\s+to|allergy\s+to|intolerant\s+to|intolerance\s+to|can['’]?t\s+(?:eat|have)|cannot\s+(?:eat|have)|don['’]?t\s+(?:eat|want|include|add)|do\s+not\s+(?:eat|want|include|add)|exclude|skip|hold\s+the|zero)\s+([^.;!?]+?)(?=(?:\.\s|\b(?:order|get|give|find|show|bring|please|i\s+want|i['’]?d\s+like)\b|$))/gi;
    let sm: RegExpExecArray | null;
    while ((sm = spanRe.exec(cleanClause)) !== null) {
      restrictionSpans.push(sm[1]!);
    }

    // Also match "<allergen>-free" / "<allergen> free" anywhere in the cleaned clause
    for (const entry of ALLERGEN_SYNONYMS) {
      for (const term of entry.terms) {
        const freeRe = new RegExp(`\\b${escapeRegex(term)}[-\\s]+free\\b`, 'i');
        if (freeRe.test(cleanClause)) {
          // If user specifically said "peanut-free", don't also trigger tree_nut
          detectedAllergens.add(entry.allergen);
          break;
        }
      }
    }

    for (const span of restrictionSpans) {
      // Remove "peanut" / "groundnut" before scanning for bare "nut" so "no peanuts" doesn't falsely add tree_nut
      const spanForTreeNut = span.replace(/\b(peanuts?|groundnuts?)\b/gi, ' ');
      for (const entry of ALLERGEN_SYNONYMS) {
        const target = entry.allergen === 'tree_nut' ? spanForTreeNut : span;
        for (const term of entry.terms) {
          const termRe = new RegExp(`\\b${escapeRegex(term)}\\b`, 'i');
          if (termRe.test(target)) {
            detectedAllergens.add(entry.allergen);
            break;
          }
        }
      }
    }
  }

  // Handle "no nuts" vs "tree nut": already handled cleanly above.
  // Check for unclear/hedged restrictions.
  const unclearReason = detectUnclearRestriction(text);
  const unclearRestriction = unclearReason !== null;

  return {
    diet: detectedDiet,
    allergens: [...detectedAllergens],
    unclearRestriction,
    unclearReason,
  };
}

