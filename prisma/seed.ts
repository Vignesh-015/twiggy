import 'dotenv/config';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { CITY_COORDS } from '../src/shared/constants.js';
import { DishRecordSchema, RestaurantRecordSchema } from '../src/shared/dataset-schemas.js';
import { generateMcpToken, hashMcpToken } from '../src/server/utils/tokens.js';

const prisma = new PrismaClient();
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const datasetDir = path.resolve(currentDir, '../dataset/twiggy_genie_v1');

async function runInBatches<T>(
  items: T[],
  batchSize: number,
  worker: (item: T) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    await Promise.all(chunk.map(worker));
  }
}

async function seedCatalog(): Promise<{ restaurants: number; dishes: number }> {
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8'),
  ) as unknown[];
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8'),
  ) as unknown[];

  const restaurants = restaurantsRaw.map((row) => RestaurantRecordSchema.parse(row));
  const dishes = dishesRaw.map((row) => DishRecordSchema.parse(row));

  await runInBatches(restaurants, 25, (r) =>
    prisma.restaurant.upsert({
      where: { id: r.id },
      update: {
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open,
        price_band: r.price_band,
      },
      create: {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open,
        price_band: r.price_band,
      },
    }),
  );

  await runInBatches(dishes, 50, (d) =>
    prisma.dish.upsert({
      where: { id: d.id },
      update: {
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
      },
      create: {
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
      },
    }),
  );

  return { restaurants: restaurants.length, dishes: dishes.length };
}

async function seedDemoUsers(): Promise<void> {
  const configuredPassword = process.env.SEED_DEMO_PASSWORD?.trim();
  const demoUsers = [
    {
      email: 'veg.demo@twiggy.local',
      name: 'Priya Demo (Veg)',
      city: 'Bengaluru',
      address: '100 Feet Road, Indiranagar, Bengaluru',
      diet: 'veg' as const,
      allergens: ['peanut'],
      defaultBudget: 500,
    },
    {
      email: 'jain.demo@twiggy.local',
      name: 'Aarav Demo (Jain)',
      city: 'Mumbai',
      address: 'Bandra West, Mumbai',
      diet: 'jain' as const,
      allergens: ['gluten'],
      defaultBudget: 600,
    },
    {
      email: 'nonveg.demo@twiggy.local',
      name: 'Rohan Demo (Non-Veg)',
      city: 'Hyderabad',
      address: 'Jubilee Hills, Hyderabad',
      diet: 'nonveg' as const,
      allergens: ['shellfish'],
      defaultBudget: 800,
    },
  ];

  for (const user of demoUsers) {
    const existing = await prisma.user.findUnique({ where: { email: user.email } });
    if (existing) {
      continue;
    }

    // Never hardcode credentials; use SEED_DEMO_PASSWORD or generate a random one per user.
    const plainPassword =
      configuredPassword && configuredPassword.length >= 8
        ? configuredPassword
        : crypto.randomBytes(12).toString('base64url');
    const passwordHash = await bcrypt.hash(plainPassword, 10);
    const mcpToken = generateMcpToken();
    const coords = CITY_COORDS[user.city] ?? CITY_COORDS.Bengaluru;

    await prisma.user.create({
      data: {
        email: user.email,
        passwordHash,
        name: user.name,
        address: user.address,
        lat: coords.lat,
        lng: coords.lng,
        city: user.city,
        diet: user.diet,
        allergens: user.allergens,
        defaultBudget: user.defaultBudget,
        mcpTokenHash: hashMcpToken(mcpToken),
        mcpTokenCreatedAt: new Date(),
        isEvalUser: false,
      },
    });

    if (!configuredPassword) {
      console.log(`Created demo user ${user.email} (random password generated; set SEED_DEMO_PASSWORD in .env to choose one).`);
    } else {
      console.log(`Created demo user ${user.email}.`);
    }
  }
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set. Add it to .env before running db:seed.');
  }

  console.log('Seeding Twiggy Genie catalog...');
  const counts = await seedCatalog();
  console.log(`Upserted ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);

  console.log('Seeding demo users (skipping existing)...');
  await seedDemoUsers();
  console.log('Seed completed successfully.');
}

main()
  .catch((err: unknown) => {
    console.error('Seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

