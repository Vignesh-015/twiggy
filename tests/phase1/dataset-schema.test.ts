import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DishRecordSchema,
  IntentRecordSchema,
  RestaurantRecordSchema,
} from '../../src/shared/dataset-schemas.js';

const datasetDir = path.resolve(process.cwd(), 'dataset/twiggy_genie_v1');

describe('real dataset schemas', () => {
  it('validates all 120 restaurants without invented fields', () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8'),
    ) as unknown[];
    expect(raw).toHaveLength(120);

    const parsed = raw.map((item) => RestaurantRecordSchema.parse(item));
    expect(parsed[0]?.id).toBe('R001');
    expect(parsed[parsed.length - 1]?.id).toBe('R120');
  });

  it('validates all 3,000 dishes including spice_level 0', () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8'),
    ) as unknown[];
    expect(raw).toHaveLength(3000);

    const parsed = raw.map((item) => DishRecordSchema.parse(item));
    expect(parsed[0]?.id).toBe('D0001');
    expect(parsed.some((d) => d.spice_level === 0)).toBe(true);
    expect(parsed.every((d) => Number.isInteger(d.price))).toBe(true);
  });

  it('validates all 40 sample intents', () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(datasetDir, 'intents.json'), 'utf8'),
    ) as unknown[];
    expect(raw).toHaveLength(40);

    raw.forEach((item) => {
      IntentRecordSchema.parse(item);
    });
  });
});

