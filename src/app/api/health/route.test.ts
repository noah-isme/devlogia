import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const queryMock = vi.fn();
const storageMock = vi.fn();
const dbState = { enabled: true };

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  get isDatabaseEnabled() {
    return dbState.enabled;
  },
  prisma: { $queryRawUnsafe: queryMock },
}));

vi.mock("@/lib/version", () => ({
  getVersionMetadata: () => ({ version: "test" }),
  fetchSchemaState: vi.fn(async () => ({ version: "2024-01-01", pending: 0 })),
}));

vi.mock("@/lib/storage", () => ({
  storageHealthCheck: storageMock,
}));

const ENV_KEYS = ["REDIS_URL", "RATE_LIMIT_REDIS_URL", "REDIS_REQUIRED", "VERCEL_ENV"] as const;
const savedEnv: Record<string, string | undefined> = {};

async function loadRoute() {
  vi.resetModules();
  (await import("@/lib/redis")).resetRedisForTests();
  return import("./route");
}

describe("/api/health redis signalling", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    dbState.enabled = true;
    queryMock.mockReset();
    queryMock.mockResolvedValue(undefined);
    storageMock.mockReset();
    storageMock.mockResolvedValue({ provider: "stub", status: "disabled" });
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  test("required + no URL + DB ok -> redis error, overall degraded, 200", async () => {
    process.env.REDIS_REQUIRED = "true";
    const { GET } = await loadRoute();
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("degraded");
    expect(body.checks.database.status).toBe("ok");
    expect(body.checks.redis).toEqual({ status: "error", error: "Redis is required but not configured" });
    expect(body.checks.rateLimit).toMatchObject({ provider: "memory", required: true, configured: false, degraded: true });
  });

  test("VERCEL_ENV=production implies required", async () => {
    process.env.VERCEL_ENV = "production";
    const { GET } = await loadRoute();
    const body = await (await GET()).json();
    expect(body.checks.redis.status).toBe("error");
    expect(body.checks.rateLimit.degraded).toBe(true);
  });

  test("required + no URL with nothing else ok -> 503", async () => {
    process.env.REDIS_REQUIRED = "true";
    dbState.enabled = false;
    const { GET } = await loadRoute();
    const response = await GET();
    expect(response.status).toBe(503);
    expect((await response.json()).status).toBe("error");
  });

  test("not required + no URL -> disabled, not degraded", async () => {
    const { GET } = await loadRoute();
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.checks.redis).toEqual({ status: "disabled" });
    expect(body.checks.rateLimit).toMatchObject({ required: false, degraded: false });
  });

  test("REDIS_URL (with empty RATE_LIMIT_REDIS_URL) is used and pinged", async () => {
    process.env.RATE_LIMIT_REDIS_URL = "";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.REDIS_REQUIRED = "true";
    const { GET } = await loadRoute();
    const body = await (await GET()).json();
    expect(body.checks.redis.status).toBe("ok");
    expect(body.checks.rateLimit).toMatchObject({ provider: "redis", configured: true, degraded: false });
  });
});
