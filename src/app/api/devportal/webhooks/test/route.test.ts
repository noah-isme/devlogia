// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type MockRedisClass from "../../../../../../tests/mocks/ioredis";

const authMock = vi.fn<() => Promise<{ user: { id: string; role: string } } | null>>();
const sendMock = vi.fn(async () => ({ status: 200, body: "ok" }));

vi.mock("@/lib/auth", () => ({
  auth: () => authMock(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/security/outbound-url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/outbound-url")>();
  return { ...actual, sendGuardedRequest: sendMock };
});

const ENV_KEYS = ["REDIS_URL", "RATE_LIMIT_REDIS_URL", "REDIS_REQUIRED", "VERCEL_ENV", "WEBHOOK_SIGNING_KEY"] as const;
const savedEnv: Record<string, string | undefined> = {};

const PUBLIC_TARGET = "http://93.184.216.34/hook";

async function loadRoute() {
  vi.resetModules();
  const MockRedis = (await import("ioredis")).default as unknown as typeof MockRedisClass;
  MockRedis.reset();
  (await import("@/lib/redis")).resetRedisForTests();
  (await import("@/lib/security/replay-store")).resetReplayStore();
  const route = await import("./route");
  return { MockRedis, POST: route.POST };
}

function post(body: unknown) {
  return new Request("http://localhost/api/devportal/webhooks/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/devportal/webhooks/test", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.WEBHOOK_SIGNING_KEY = "test-signing-key";
    authMock.mockReset();
    authMock.mockResolvedValue({ user: { id: "u1", role: "admin" } });
    sendMock.mockClear();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  test("401 without a session", async () => {
    authMock.mockResolvedValue(null);
    const { POST } = await loadRoute();
    const response = await POST(post({ url: PUBLIC_TARGET, event: "ping" }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  test("403 for the viewer role", async () => {
    authMock.mockResolvedValue({ user: { id: "u1", role: "viewer" } });
    const { POST } = await loadRoute();
    const response = await POST(post({ url: PUBLIC_TARGET, event: "ping" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
  });

  test.each(["http://127.0.0.1/", "http://169.254.169.254/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/"])(
    "400 for blocked target %s",
    async (url) => {
      const { POST } = await loadRoute();
      const response = await POST(post({ url, event: "ping" }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Target host not allowed" });
      expect(sendMock).not.toHaveBeenCalled();
    },
  );

  test("400 for a nonce longer than 128 characters", async () => {
    const { POST } = await loadRoute();
    const response = await POST(post({ url: PUBLIC_TARGET, event: "ping", nonce: "x".repeat(129) }));
    expect(response.status).toBe(400);
  });

  test("dispatches a signed request and rejects a duplicate nonce with 409 (memory store)", async () => {
    const { POST } = await loadRoute();
    const first = await POST(post({ url: PUBLIC_TARGET, event: "ping", nonce: "n-1" }));
    expect(first.status).toBe(200);
    expect((await first.json()).result.status).toBe(200);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = sendMock.mock.calls[0] as unknown as [URL, { headers: Record<string, string> }];
    expect(targetUrl.href).toBe(PUBLIC_TARGET);
    expect(init.headers["x-devlogia-nonce"]).toBe("n-1");
    expect(init.headers["x-devlogia-signature"]).toMatch(/^[a-f0-9]{64}$/);

    const second = await POST(post({ url: PUBLIC_TARGET, event: "ping", nonce: "n-1" }));
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "Replay detected" });
  });

  test("Redis NX path detects replays across requests", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    const { MockRedis, POST } = await loadRoute();
    const first = await POST(post({ url: PUBLIC_TARGET, event: "ping", nonce: "n-redis" }));
    expect(first.status).toBe(200);
    const second = await POST(post({ url: PUBLIC_TARGET, event: "ping", nonce: "n-redis" }));
    expect(second.status).toBe(409);
    expect(MockRedis.calls.set).toBe(2);
    expect(MockRedis.store.has("replay:webhook-test:n-redis")).toBe(true);
  });

  test("503 when Redis is required but not configured", async () => {
    process.env.REDIS_REQUIRED = "true";
    const { POST } = await loadRoute();
    const response = await POST(post({ url: PUBLIC_TARGET, event: "ping" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Replay protection unavailable" });
    expect(sendMock).not.toHaveBeenCalled();
  });

  test("400 when the connect-time lookup blocks the target", async () => {
    const { OutboundAddressBlockedError } = await import("@/lib/security/outbound-url");
    sendMock.mockRejectedValueOnce(new OutboundAddressBlockedError("rebind.test"));
    const { POST } = await loadRoute();
    const response = await POST(post({ url: PUBLIC_TARGET, event: "ping" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Target host not allowed" });
  });
});
