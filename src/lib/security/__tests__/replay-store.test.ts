import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type MockRedisClass from "../../../../tests/mocks/ioredis";

const loggerError = vi.fn();

vi.mock("@/lib/logger", () => ({
  logger: { error: loggerError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const ENV_KEYS = ["REDIS_URL", "RATE_LIMIT_REDIS_URL", "REDIS_REQUIRED", "VERCEL_ENV", "REDIS_RETRY_COOLDOWN_MS"] as const;
const savedEnv: Record<string, string | undefined> = {};

async function load() {
  vi.resetModules();
  const MockRedis = (await import("ioredis")).default as unknown as typeof MockRedisClass;
  MockRedis.reset();
  const redis = await import("@/lib/redis");
  redis.resetRedisForTests();
  const store = await import("@/lib/security/replay-store");
  store.resetReplayStore();
  return { MockRedis, redis, store };
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  loggerError.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("replay store", () => {
  test("memory fallback: first use registers, duplicate is rejected, expiry frees the nonce", async () => {
    vi.useFakeTimers();
    const { store } = await load();

    await expect(store.registerNonce("abc", 1_000)).resolves.toBe(true);
    await expect(store.registerNonce("abc", 1_000)).resolves.toBe(false);

    vi.advanceTimersByTime(1_001);
    await expect(store.registerNonce("abc", 1_000)).resolves.toBe(true);
  });

  test("required without Redis configured throws ReplayStoreUnavailableError", async () => {
    process.env.REDIS_REQUIRED = "true";
    const { store } = await load();
    await expect(store.registerNonce("abc", 1_000)).rejects.toBeInstanceOf(store.ReplayStoreUnavailableError);
  });

  test("VERCEL_ENV=production implies required", async () => {
    process.env.VERCEL_ENV = "production";
    const { store } = await load();
    await expect(store.registerNonce("abc", 1_000)).rejects.toBeInstanceOf(store.ReplayStoreUnavailableError);
  });

  test("REDIS_REQUIRED=false overrides VERCEL_ENV=production", async () => {
    process.env.VERCEL_ENV = "production";
    process.env.REDIS_REQUIRED = "false";
    const { store } = await load();
    await expect(store.registerNonce("abc", 1_000)).resolves.toBe(true);
  });

  test("Redis path uses SET PX NX semantics", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, store } = await load();

    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(true);
    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(false);
    expect(MockRedis.calls.set).toBe(2);
    expect(MockRedis.store.has("replay:webhook-test:n1")).toBe(true);
  });

  test("Redis expiry frees the nonce", async () => {
    vi.useFakeTimers();
    process.env.REDIS_URL = "redis://localhost:6379";
    const { store } = await load();

    await expect(store.registerNonce("n1", 1_000)).resolves.toBe(true);
    vi.advanceTimersByTime(1_001);
    await expect(store.registerNonce("n1", 1_000)).resolves.toBe(true);
  });

  test("empty RATE_LIMIT_REDIS_URL falls through to REDIS_URL", async () => {
    process.env.RATE_LIMIT_REDIS_URL = "";
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, store } = await load();
    await store.registerNonce("n1", 1_000);
    expect(MockRedis.instances[0]?.url).toBe("redis://localhost:6379");
  });

  test("Redis error falls back to memory, opens the circuit and logs once", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, redis, store } = await load();

    await expect(store.registerNonce("warm", 5_000)).resolves.toBe(true);
    MockRedis.controls.commandError = new Error("boom");

    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(true);
    expect(redis.isRedisCircuitOpen()).toBe(true);
    expect(loggerError).toHaveBeenCalledTimes(1);

    const setCalls = MockRedis.calls.set;
    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(false);
    expect(MockRedis.calls.set).toBe(setCalls);
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  test("Redis error when required throws instead of degrading", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.REDIS_REQUIRED = "true";
    const { MockRedis, store } = await load();
    MockRedis.controls.commandError = new Error("boom");

    await expect(store.registerNonce("n1", 5_000)).rejects.toBeInstanceOf(store.ReplayStoreUnavailableError);
    // Circuit open: still unavailable, without touching Redis.
    const setCalls = MockRedis.calls.set;
    await expect(store.registerNonce("n2", 5_000)).rejects.toBeInstanceOf(store.ReplayStoreUnavailableError);
    expect(MockRedis.calls.set).toBe(setCalls);
  });

  test("Redis connect failure falls back to memory when not required", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, redis, store } = await load();
    MockRedis.controls.connectError = new Error("ECONNREFUSED");

    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(true);
    await expect(store.registerNonce("n1", 5_000)).resolves.toBe(false);
    expect(redis.isRedisCircuitOpen()).toBe(true);
    expect(MockRedis.calls.connect).toBe(1);
  });
});
