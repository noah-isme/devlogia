import { describe, expect, test, beforeEach, afterEach, vi } from "vitest";

import type MockRedisClass from "../../../tests/mocks/ioredis";

const loggerError = vi.fn();

vi.mock("@/lib/logger", () => ({
  logger: { error: loggerError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

let ratelimitModule: typeof import("@/lib/ratelimit") | null = null;

async function loadModule() {
  if (!ratelimitModule) {
    ratelimitModule = await import("@/lib/ratelimit");
  }
  return ratelimitModule;
}

async function loadWithRedis() {
  const MockRedis = (await import("ioredis")).default as unknown as typeof MockRedisClass;
  MockRedis.reset();
  const redis = await import("@/lib/redis");
  redis.resetRedisForTests();
  const mod = await loadModule();
  return { MockRedis, redis, mod };
}

const ENV_KEYS = [
  "RATE_LIMIT_ALLOWLIST",
  "RATE_LIMIT_REDIS_URL",
  "REDIS_URL",
  "REDIS_REQUIRED",
  "VERCEL_ENV",
  "REDIS_RETRY_COOLDOWN_MS",
  "INTERNAL_REQUEST_SECRET",
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  jestReset();
  loggerError.mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  const mod = await loadModule();
  mod.resetRateLimits();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function jestReset() {
  ratelimitModule = null;
  vi.resetModules();
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
}

describe("ratelimit", () => {
  test("allows within limit", async () => {
    const mod = await loadModule();
    const result = await mod.checkRateLimit("test", 3, 1_000);
    expect(result.success).toBe(true);
    expect(result.remaining).toBeGreaterThanOrEqual(0);
  });

  test("blocks after exceeding limit", async () => {
    const mod = await loadModule();
    await mod.checkRateLimit("limit", 1, 1_000);
    const result = await mod.checkRateLimit("limit", 1, 1_000);
    expect(result.success).toBe(false);
    expect(result.blocked).toBe(true);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  test("respects allowlist", async () => {
    process.env.RATE_LIMIT_ALLOWLIST = "127.0.0.1";
    const mod = await loadModule();
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    const key = mod.resolveRateLimitKey(request, "fallback");
    const result = await mod.checkRateLimit(key, 1, 1_000, { bypass: mod.isRateLimitBypassed(request) });
    expect(result.success).toBe(true);
    expect(result.remaining).toBeGreaterThanOrEqual(0);
  });
});

describe("ratelimit redis path", () => {
  test("uses Redis when configured", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, mod } = await loadWithRedis();

    const first = await mod.checkRateLimit("r1", 1, 1_000);
    const second = await mod.checkRateLimit("r1", 1, 1_000);
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(second.blocked).toBe(true);
    expect(MockRedis.calls.eval).toBe(2);
    expect(MockRedis.calls.incr).toBe(1);
    expect(mod.getRateLimitDiagnostics().provider).toBe("redis");
  });

  test("eval error falls back to memory, logs once, and the circuit skips Redis until the cooldown elapses", async () => {
    vi.useFakeTimers();
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, redis, mod } = await loadWithRedis();

    // Warm the client so the failure happens on a command, not on connect.
    await mod.checkRateLimit("warm", 5, 1_000);
    const connectsBefore = MockRedis.calls.connect;
    MockRedis.controls.commandError = new Error("redis command timeout");

    const failed = await mod.checkRateLimit("r2", 5, 1_000);
    expect(failed.success).toBe(true);
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError.mock.calls[0]?.[1]).toBe("Rate limiter Redis error; falling back to memory");
    expect(redis.isRedisCircuitOpen()).toBe(true);

    const evalCalls = MockRedis.calls.eval ?? 0;
    const getCalls = MockRedis.calls.get ?? 0;
    const initSpy = vi.spyOn(redis, "initRedis");

    const withinCooldown = await mod.checkRateLimit("r2", 5, 1_000);
    expect(withinCooldown.success).toBe(true);
    expect(MockRedis.calls.eval ?? 0).toBe(evalCalls);
    expect(MockRedis.calls.get ?? 0).toBe(getCalls);
    expect(initSpy).not.toHaveBeenCalled();
    expect(MockRedis.calls.connect).toBe(connectsBefore);
    expect(loggerError).toHaveBeenCalledTimes(1);

    const diagnostics = mod.getRateLimitDiagnostics();
    expect(diagnostics.provider).toBe("memory");
    expect(diagnostics.circuitOpen).toBe(true);
    expect(diagnostics.lastError).toBe("redis command timeout");

    // After the cooldown Redis is tried again.
    MockRedis.controls.commandError = null;
    vi.advanceTimersByTime(45_001);
    await mod.checkRateLimit("r3", 5, 1_000);
    expect(MockRedis.calls.get).toBeGreaterThan(getCalls);
    expect(MockRedis.calls.eval).toBeGreaterThan(evalCalls);
    expect(redis.isRedisCircuitOpen()).toBe(false);
  });

  test("required but unconfigured logs a single error per process and reports degraded", async () => {
    process.env.REDIS_REQUIRED = "true";
    const { mod } = await loadWithRedis();

    await mod.checkRateLimit("a", 5, 1_000);
    await mod.checkRateLimit("b", 5, 1_000);
    await mod.checkRateLimit("c", 5, 1_000);
    expect(loggerError).toHaveBeenCalledTimes(1);

    const diagnostics = mod.getRateLimitDiagnostics();
    expect(diagnostics).toMatchObject({
      provider: "memory",
      required: true,
      configured: false,
      circuitOpen: false,
      degraded: true,
    });
  });

  test("not required and unconfigured is not degraded and does not log", async () => {
    const { mod } = await loadWithRedis();
    await mod.checkRateLimit("a", 5, 1_000);
    expect(loggerError).not.toHaveBeenCalled();
    expect(mod.getRateLimitDiagnostics()).toMatchObject({ required: false, degraded: false, configured: false });
  });
});

describe("internal header bypass", () => {
  function requestWith(value: string) {
    return new Request("https://example.com", { headers: { "x-devlogia-internal": value } });
  }

  test("header is ignored when INTERNAL_REQUEST_SECRET is unset", async () => {
    const mod = await loadModule();
    expect(mod.isRateLimitBypassed(requestWith("some-secret"))).toBe(false);
  });

  test("legacy 1/true/internal values are not bypassed", async () => {
    const mod = await loadModule();
    for (const value of ["1", "true", "internal", "TRUE"]) {
      expect(mod.isRateLimitBypassed(requestWith(value))).toBe(false);
    }
    process.env.INTERNAL_REQUEST_SECRET = "s3cret-value";
    for (const value of ["1", "true", "internal"]) {
      expect(mod.isRateLimitBypassed(requestWith(value))).toBe(false);
    }
  });

  test("wrong value is not bypassed", async () => {
    process.env.INTERNAL_REQUEST_SECRET = "s3cret-value";
    const mod = await loadModule();
    expect(mod.isRateLimitBypassed(requestWith("s3cret-valuX"))).toBe(false);
    expect(mod.isRateLimitBypassed(requestWith("short"))).toBe(false);
  });

  test("correct value is bypassed", async () => {
    process.env.INTERNAL_REQUEST_SECRET = "s3cret-value";
    const mod = await loadModule();
    expect(mod.isRateLimitBypassed(requestWith("s3cret-value"))).toBe(true);
  });
});
