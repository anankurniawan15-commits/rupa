import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    // Bawaan Prisma (tunggu 2 dtk, transaksi 5 dtk) terlalu ketat bila server dan database berjauhan:
    // checkout menjalankan belasan query dalam satu transaksi.
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
