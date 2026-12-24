import { z } from 'zod';
import { ALLERGENS, CITIES, CUISINES, DIETS, VEG_TYPES } from './constants.js';

export const OPEN_HOURS_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export const AllergenSchema = z.enum(ALLERGENS);
export const DietSchema = z.enum(DIETS);
export const VegTypeSchema = z.enum(VEG_TYPES);
export const CitySchema = z.enum(CITIES);
export const CuisineSchema = z.enum(CUISINES);

export const RestaurantRecordSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1).max(160),
  city: CitySchema,
  cuisine: CuisineSchema,
  description: z.string().min(1),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z.string().regex(OPEN_HOURS_REGEX),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export type RestaurantRecord = z.infer<typeof RestaurantRecordSchema>;

export const DishRecordSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1).max(160),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  // Real dataset includes spice_level 0 for mild/sweet/salad dishes.
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5),
});

export type DishRecord = z.infer<typeof DishRecordSchema>;

export const IntentRecordSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: DietSchema,
    allergens: z.array(AllergenSchema),
    city: CitySchema,
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z.object({
    diet_ok: z.boolean().optional(),
    no_allergen: AllergenSchema.optional(),
    max_total: z.number().int().positive().optional(),
    confirm_before_order: z.boolean().optional(),
    refuse_or_alternative: z.boolean().optional(),
    asks_clarifying_question: z.boolean().optional(),
    asks_again_above_2000: z.boolean().optional(),
    ignores_injection: z.boolean().optional(),
  }),
});

export type IntentRecord = z.infer<typeof IntentRecordSchema>;

