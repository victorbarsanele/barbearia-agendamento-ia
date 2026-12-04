import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const globalWithDotenvFlag = globalThis as typeof globalThis & {
    __dotenvConfigLoaded?: boolean;
};

if (!globalWithDotenvFlag.__dotenvConfigLoaded && !process.env.VITEST) {
    dotenv.config({ override: true });
    globalWithDotenvFlag.__dotenvConfigLoaded = true;
}

if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL nao definida no ambiente.');
}

function poolTimeoutFromEnv(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
    idleTimeoutMillis: poolTimeoutFromEnv('PG_POOL_IDLE_TIMEOUT_MS', 300_000),
    keepAlive: true,
    connectionTimeoutMillis: poolTimeoutFromEnv(
        'PG_POOL_CONNECTION_TIMEOUT_MS',
        10_000,
    ),
});

const prisma = new PrismaClient({
    adapter,
});

export default prisma;
