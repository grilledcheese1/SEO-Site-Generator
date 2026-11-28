import Redis from "ioredis";

// Centralized Redis Client
const globalForRedis = global as unknown as { redis: Redis };

export const redis =
    globalForRedis.redis ||
    new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy() {
            return null; // Don't retry
        }
    });

redis.on("error", () => {
    // Silence connection errors for local testing fallback
});

if (process.env.NODE_ENV !== "production") globalForRedis.redis = redis;

export async function getCached<T>(key: string): Promise<T | null> {
    try {
        if (redis.status !== 'ready') return null;
        const data = await redis.get(key);
        if (!data) return null;
        return JSON.parse(data) as T;
    } catch (err) {
        return null;
    }
}

export async function setCached(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
        if (redis.status !== 'ready') return;
        await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
    } catch (err) {
        // Ignore cache setting errors
    }
}

export async function invalidateCache(key: string): Promise<void> {
    try {
        if (redis.status !== 'ready') return;
        await redis.del(key);
    } catch (err) {
        // Ignore cache setting errors
    }
}
