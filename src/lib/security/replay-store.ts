import { logger } from "@/lib/logger";
import {
  getRedis,
  getRedisRetryCooldownMs,
  getRedisUrl,
  initRedis,
  isRedisAvailable,
  isRedisRequired,
  markRedisFailure,
  reportRedisRequiredButMissing,
} from "@/lib/redis";

const KEY_PREFIX = "replay:webhook-test:";

export class ReplayStoreUnavailableError extends Error {
  constructor(message = "Replay protection store is unavailable") {
    super(message);
    this.name = "ReplayStoreUnavailableError";
  }
}

const memoryNonces = new Map<string, number>();
let lastErrorLogAt: number | null = null;

function registerInMemory(nonce: string, ttlMs: number) {
  const now = Date.now();
  for (const [key, expiresAt] of memoryNonces) {
    if (expiresAt <= now) {
      memoryNonces.delete(key);
    }
  }

  const existing = memoryNonces.get(nonce);
  if (existing !== undefined && existing > now) {
    return false;
  }

  memoryNonces.set(nonce, now + ttlMs);
  return true;
}

function logRedisError(error: unknown) {
  const now = Date.now();
  if (lastErrorLogAt === null || now - lastErrorLogAt >= getRedisRetryCooldownMs()) {
    lastErrorLogAt = now;
    logger.error({ err: error }, "Replay store Redis error; falling back to memory");
  }
}

async function resolveRedis() {
  if (!getRedisUrl()) {
    reportRedisRequiredButMissing();
    return null;
  }
  if (!isRedisAvailable()) {
    return null;
  }
  return getRedis() ?? (await initRedis());
}

/**
 * Registers a nonce for `ttlMs`. Returns `false` when the nonce was already seen
 * (replay). Uses Redis `SET ... PX ttl NX` when available; otherwise a
 * per-instance Map. When Redis is required (`isRedisRequired()`) but unavailable,
 * throws `ReplayStoreUnavailableError` instead of degrading to memory.
 */
export async function registerNonce(nonce: string, ttlMs: number): Promise<boolean> {
  const required = isRedisRequired();
  const redis = await resolveRedis();

  if (redis) {
    try {
      const result = await redis.set(`${KEY_PREFIX}${nonce}`, "1", "PX", ttlMs, "NX");
      return result === "OK";
    } catch (error) {
      markRedisFailure(error);
      logRedisError(error);
      if (required) {
        throw new ReplayStoreUnavailableError();
      }
      return registerInMemory(nonce, ttlMs);
    }
  }

  if (required) {
    throw new ReplayStoreUnavailableError();
  }
  return registerInMemory(nonce, ttlMs);
}

export function resetReplayStore() {
  memoryNonces.clear();
  lastErrorLogAt = null;
}
