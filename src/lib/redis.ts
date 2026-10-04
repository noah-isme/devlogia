import Redis from "ioredis";

import { logger } from "@/lib/logger";

type RedisClient = Redis | null;

const DEFAULT_RETRY_COOLDOWN_MS = 45_000;

let client: RedisClient = null;
let initializing: Promise<RedisClient> | null = null;
let lastError: Error | null = null;
// Circuit breaker: while `Date.now() < downUntil`, Redis is treated as unavailable
// so callers fall back immediately instead of paying a connect/command timeout.
let downUntil = 0;
let requiredMissingLogged = false;

/**
 * Redis URL used for shared state. `||` (not `??`) so an empty string, as set in
 * CI (`RATE_LIMIT_REDIS_URL: ""`), falls through to `REDIS_URL`.
 */
export function getRedisUrl(): string {
  return process.env.RATE_LIMIT_REDIS_URL || process.env.REDIS_URL || "";
}

/**
 * Whether production-grade shared state is required. Explicit `REDIS_REQUIRED`
 * wins; otherwise only Vercel production requires it (`NODE_ENV` is also
 * "production" in CI e2e, Lighthouse and previews, so it is not used).
 */
export function isRedisRequired(): boolean {
  const flag = process.env.REDIS_REQUIRED;
  if (flag !== undefined && flag !== "") {
    return flag === "true";
  }
  return process.env.VERCEL_ENV === "production";
}

export function getRedisRetryCooldownMs(): number {
  const parsed = Number(process.env.REDIS_RETRY_COOLDOWN_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETRY_COOLDOWN_MS;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function isRedisCircuitOpen(): boolean {
  return Date.now() < downUntil;
}

/** True when Redis is configured and the circuit breaker is closed. */
export function isRedisAvailable(): boolean {
  return Boolean(getRedisUrl()) && !isRedisCircuitOpen();
}

/**
 * Records a Redis connect or command failure and opens the circuit for the
 * retry cooldown. Returns `true` when this call opened a previously closed circuit.
 */
export function markRedisFailure(error: unknown): boolean {
  lastError = toError(error);
  const wasOpen = isRedisCircuitOpen();
  downUntil = Date.now() + getRedisRetryCooldownMs();
  return !wasOpen;
}

/** Logs (once per process) that Redis is required but no URL is configured. */
export function reportRedisRequiredButMissing(): void {
  if (requiredMissingLogged || !isRedisRequired() || getRedisUrl()) {
    return;
  }
  requiredMissingLogged = true;
  logger.error(
    { component: "redis" },
    "Redis is required (REDIS_REQUIRED/VERCEL_ENV=production) but REDIS_URL/RATE_LIMIT_REDIS_URL is not configured; rate limiting and replay protection will run per-instance in memory",
  );
}

function createClient(url: string) {
  const instance = new Redis(url, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    enableOfflineQueue: false,
    connectTimeout: 2_000,
    commandTimeout: 500,
    lazyConnect: true,
    reconnectOnError: (err) => {
      logger.warn({ err }, "Redis reconnect requested");
      return true;
    },
  });

  instance.on("error", (error) => {
    if (markRedisFailure(error)) {
      logger.error({ err: lastError }, "Redis connection error");
    }
  });

  instance.on("end", () => {
    logger.warn({ component: "redis" }, "Redis connection closed");
  });

  return instance;
}

export async function initRedis(): Promise<RedisClient> {
  if (isRedisCircuitOpen()) {
    return null;
  }

  if (client) {
    return client;
  }

  const url = getRedisUrl();
  if (!url) {
    return null;
  }

  if (!initializing) {
    initializing = (async () => {
      const instance = createClient(url);
      try {
        await instance.connect();
        client = instance;
        lastError = null;
        logger.info({ component: "redis" }, "Redis connected");
        return client;
      } catch (error) {
        markRedisFailure(error);
        logger.error({ err: lastError }, "Failed to connect to Redis");
        instance.disconnect();
        client = null;
        return null;
      } finally {
        initializing = null;
      }
    })();
  }

  return initializing;
}

export function getRedis(): RedisClient {
  if (isRedisCircuitOpen()) {
    return null;
  }
  return client;
}

export function getRedisLastError(): Error | null {
  return lastError;
}

export async function closeRedis() {
  if (client) {
    await client.quit();
    client = null;
  }
}

export function resetRedisForTests() {
  client = null;
  initializing = null;
  lastError = null;
  downUntil = 0;
  requiredMissingLogged = false;
}
