import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __twiggyPrisma: PrismaClient | undefined;
}

export function getPrisma(): PrismaClient {
  if (!globalThis.__twiggyPrisma) {
    globalThis.__twiggyPrisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    });
  }
  return globalThis.__twiggyPrisma;
}

export const prisma = getPrisma();

export async function checkDatabaseConnection(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

