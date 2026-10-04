import crypto from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  keyLast4: string;
  scopes: unknown;
  status: "ACTIVE" | "REVOKED";
  createdById: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

const state = vi.hoisted(() => ({
  enabled: true,
  rows: new Map<string, Row>(),
  failWith: null as unknown,
  seq: 0,
}));

const authMock = vi.hoisted(() => vi.fn());

function maybeFail() {
  if (state.failWith) {
    throw state.failWith;
  }
}

const apiKeyDelegate = vi.hoisted(() => ({
  create: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  get isDatabaseEnabled() {
    return state.enabled;
  },
  prisma: { apiKey: apiKeyDelegate },
}));

vi.mock("@/lib/auth", () => ({
  auth: () => authMock(),
}));

import {
  getAllApiKeys,
  getAllApiKeysWithStatus,
  getEnvApiKeys,
  issueApiKey,
  ManagedKeysUnavailableError,
  revokeApiKey,
  verifyApiKey,
} from "@/lib/security/api-keys";
import { GET, POST } from "@/app/api/admin/api-keys/route";
import { DELETE } from "@/app/api/admin/api-keys/[id]/route";

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const missingTable = Object.assign(new Error("The table `ApiKey` does not exist"), { code: "P2021" });

function installDelegate() {
  apiKeyDelegate.create.mockImplementation(async ({ data }: { data: Partial<Row> }) => {
    maybeFail();
    state.seq += 1;
    const row: Row = {
      id: `ck_${state.seq}`,
      name: data.name!,
      keyHash: data.keyHash!,
      keyPrefix: data.keyPrefix!,
      keyLast4: data.keyLast4!,
      scopes: data.scopes ?? [],
      status: data.status ?? "ACTIVE",
      createdById: data.createdById ?? null,
      createdAt: data.createdAt ?? new Date(),
      expiresAt: data.expiresAt ?? null,
      lastUsedAt: null,
      revokedAt: null,
    };
    state.rows.set(row.id, row);
    return { ...row };
  });
  apiKeyDelegate.findMany.mockImplementation(async () => {
    maybeFail();
    return [...state.rows.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((row) => ({ ...row }));
  });
  apiKeyDelegate.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) => {
    maybeFail();
    const row = [...state.rows.values()].find((candidate) => candidate.keyHash === where.keyHash);
    return row ? { ...row } : null;
  });
  apiKeyDelegate.updateMany.mockImplementation(
    async ({ where, data }: { where: { id: string; status: Row["status"] }; data: Partial<Row> }) => {
      maybeFail();
      const row = state.rows.get(where.id);
      if (!row || row.status !== where.status) {
        return { count: 0 };
      }
      Object.assign(row, data);
      return { count: 1 };
    },
  );
  apiKeyDelegate.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      const row = state.rows.get(where.id);
      if (!row) {
        throw new Error("not found");
      }
      Object.assign(row, data);
      return { ...row };
    },
  );
}

function jsonRequest(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const deleteParams = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  state.enabled = true;
  state.rows.clear();
  state.failWith = null;
  state.seq = 0;
  vi.clearAllMocks();
  installDelegate();
  authMock.mockResolvedValue({ user: { id: "user_admin", role: "admin" } });
  delete process.env.DEVPORTAL_SANDBOX_API_KEY;
  delete process.env.FEDERATION_API_KEY;
  delete process.env.DEVLOGIA_SDK_TOKEN;
  delete process.env.DEVLOGIA_API_KEYS;
  delete process.env.API_KEYS;
});

describe("API key library", () => {
  it("loads environment-configured API keys from process.env", async () => {
    process.env.DEVPORTAL_SANDBOX_API_KEY = "test_sandbox_key_123";
    process.env.FEDERATION_API_KEY = "test_federation_key_456";

    const envKeys = getEnvApiKeys();
    expect(envKeys.some((k) => k.key === "test_sandbox_key_123")).toBe(true);
    expect(envKeys.some((k) => k.key === "test_federation_key_456")).toBe(true);

    const allKeys = await getAllApiKeys();
    expect(allKeys.filter((k) => k.source === "env")).toHaveLength(2);
  });

  it("issues a key, storing only its hash", async () => {
    const { record, secretKey } = await issueApiKey({
      name: "GitHub Actions CI",
      scopes: ["posts:write", "analytics:read"],
      expiresDays: 30,
      createdById: "user_admin",
    });

    expect(secretKey).toMatch(/^devlogia_sk_[a-f0-9]{48}$/);
    expect(record.name).toBe("GitHub Actions CI");
    expect(record.scopes).toEqual(["posts:write", "analytics:read"]);
    expect(record.source).toBe("managed");
    expect(record.status).toBe("active");
    expect(record.expiresAt).not.toBeNull();
    expect(record.key).toBe(record.displayKey);
    expect(record.displayKey).toBe(`${secretKey.slice(0, 7)}…${secretKey.slice(-4)}`);

    const [stored] = [...state.rows.values()];
    expect(stored.keyHash).toBe(sha256(secretKey));
    expect(stored.keyPrefix).toBe(secretKey.slice(0, 7));
    expect(stored.keyLast4).toBe(secretKey.slice(-4));
    expect(stored.createdById).toBe("user_admin");
    expect(JSON.stringify(stored)).not.toContain(secretKey);

    const listed = await getAllApiKeys();
    expect(JSON.stringify(listed)).not.toContain(secretKey);
    expect(JSON.stringify(listed)).not.toMatch(/devlogia_sk_[a-f0-9]{8,}/);
  });

  it("filters unknown scopes and defaults to posts:read", async () => {
    const { record } = await issueApiKey({
      name: "Odd",
      scopes: ["bogus:scope" as never],
    });
    expect(record.scopes).toEqual(["posts:read"]);
  });

  it("verifies keys by plaintext and enforces scopes", async () => {
    const { secretKey } = await issueApiKey({ name: "Analytics Service", scopes: ["analytics:read"] });

    expect((await verifyApiKey(secretKey, "analytics:read")).valid).toBe(true);

    const wrongScope = await verifyApiKey(secretKey, "posts:write");
    expect(wrongScope.valid).toBe(false);
    expect(wrongScope.reason).toContain("lacks required scope");

    const missing = await verifyApiKey("invalid_key_999");
    expect(missing.valid).toBe(false);

    expect((await verifyApiKey("")).reason).toBe("Missing API key");
  });

  it("verifies environment keys with constant-time comparison", async () => {
    process.env.DEVPORTAL_SANDBOX_API_KEY = "test_sandbox_key_123";
    const timingSafeEqual = vi.spyOn(crypto, "timingSafeEqual");

    expect((await verifyApiKey("test_sandbox_key_123", "posts:read")).valid).toBe(true);
    expect(timingSafeEqual).toHaveBeenCalled();
    expect((await verifyApiKey("test_sandbox_key_12", "posts:read")).valid).toBe(false);
    expect((await verifyApiKey("test_sandbox_key_123", "posts:write")).valid).toBe(false);
    timingSafeEqual.mockRestore();
  });

  it("rejects expired keys", async () => {
    const { record, secretKey } = await issueApiKey({ name: "Short", scopes: ["posts:read"], expiresDays: 1 });
    state.rows.get(record.id)!.expiresAt = new Date(Date.now() - 1000);

    const result = await verifyApiKey(secretKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("expired");
  });

  it("revokes managed keys and rejects them afterwards", async () => {
    const { record, secretKey } = await issueApiKey({ name: "Temporary Key", scopes: ["posts:read"] });
    expect((await verifyApiKey(secretKey)).valid).toBe(true);

    expect(await revokeApiKey(record.id)).toBe(true);
    expect(state.rows.get(record.id)!.status).toBe("REVOKED");
    expect(state.rows.get(record.id)!.revokedAt).toBeInstanceOf(Date);
    expect(await revokeApiKey(record.id)).toBe(false);

    const result = await verifyApiKey(secretKey);
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("revoked");

    const listed = await getAllApiKeys();
    expect(listed.find((k) => k.id === record.id)?.status).toBe("revoked");
  });

  it("records lastUsedAt on successful verification without blocking", async () => {
    const { record, secretKey } = await issueApiKey({ name: "Usage", scopes: ["posts:read"] });

    const result = await verifyApiKey(secretKey);
    expect(result.valid).toBe(true);
    expect(result.record?.lastUsedAt).not.toBeNull();
    await flush();
    expect(apiKeyDelegate.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: record.id }, data: { lastUsedAt: expect.any(Date) } }),
    );
    expect(state.rows.get(record.id)!.lastUsedAt).toBeInstanceOf(Date);
  });

  it("swallows lastUsedAt update failures", async () => {
    const { secretKey } = await issueApiKey({ name: "Usage", scopes: ["posts:read"] });
    apiKeyDelegate.update.mockRejectedValueOnce(new Error("db down"));

    expect((await verifyApiKey(secretKey)).valid).toBe(true);
    await flush();
  });

  it("degrades to env keys when the ApiKey table is missing (P2021)", async () => {
    process.env.FEDERATION_API_KEY = "test_federation_key_456";
    state.failWith = missingTable;

    const status = await getAllApiKeysWithStatus();
    expect(status.managedUnavailable).toBe(true);
    expect(status.keys.map((k) => k.id)).toEqual(["env_federation_key"]);

    await expect(issueApiKey({ name: "x", scopes: ["posts:read"] })).rejects.toBeInstanceOf(
      ManagedKeysUnavailableError,
    );
    await expect(revokeApiKey("ck_1")).rejects.toBeInstanceOf(ManagedKeysUnavailableError);
    expect((await verifyApiKey("devlogia_sk_unknown")).valid).toBe(false);
  });

  it("propagates unexpected database errors", async () => {
    state.failWith = new Error("connection reset");
    await expect(getAllApiKeysWithStatus()).rejects.toThrow("connection reset");
  });

  it("reports managed keys unavailable when the database is disabled", async () => {
    state.enabled = false;

    const status = await getAllApiKeysWithStatus();
    expect(status.managedUnavailable).toBe(true);
    await expect(issueApiKey({ name: "x", scopes: ["posts:read"] })).rejects.toBeInstanceOf(
      ManagedKeysUnavailableError,
    );
    await expect(revokeApiKey("ck_1")).rejects.toBeInstanceOf(ManagedKeysUnavailableError);
    expect(apiKeyDelegate.findMany).not.toHaveBeenCalled();
  });
});

describe("/api/admin/api-keys routes", () => {
  const listUrl = "http://localhost/api/admin/api-keys";

  it("GET returns 401 without a session", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("GET returns 403 for editors", async () => {
    authMock.mockResolvedValue({ user: { id: "u2", role: "editor" } });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  it("GET lists keys for tenantAdmin without any plaintext secret", async () => {
    process.env.DEVLOGIA_SDK_TOKEN = "sdk_plaintext_token_abcdef";
    const { secretKey } = await issueApiKey({ name: "Listed", scopes: ["posts:read"] });
    authMock.mockResolvedValue({ user: { id: "u3", role: "tenantAdmin" } });

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["keys"]);
    expect(body.keys).toHaveLength(2);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(secretKey);
    expect(serialized).not.toContain("sdk_plaintext_token_abcdef");
    expect(serialized).not.toMatch(/devlogia_sk_/);
    for (const key of body.keys) {
      expect(key.key).toBe(key.displayKey);
    }
  });

  it("POST returns 401 without a session", async () => {
    authMock.mockResolvedValue(null);
    const res = await POST(jsonRequest(listUrl, "POST", { name: "x", scopes: ["posts:read"] }));
    expect(res.status).toBe(401);
  });

  it("POST returns 403 for tenantAdmin", async () => {
    authMock.mockResolvedValue({ user: { id: "u3", role: "tenantAdmin" } });
    const res = await POST(jsonRequest(listUrl, "POST", { name: "x", scopes: ["posts:read"] }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    expect(apiKeyDelegate.create).not.toHaveBeenCalled();
  });

  it("POST returns 400 for an invalid body", async () => {
    const res = await POST(jsonRequest(listUrl, "POST", { name: "", scopes: [] }));
    expect(res.status).toBe(400);
  });

  it("POST issues a key, returns the secret once and records the creator", async () => {
    const res = await POST(
      jsonRequest(listUrl, "POST", { name: "CI", scopes: ["posts:read"], expiresDays: 30 }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["message", "record", "secretKey"]);
    expect(body.message).toBe("Scoped API key issued successfully");
    expect(body.secretKey).toMatch(/^devlogia_sk_[a-f0-9]{48}$/);
    expect(body.record.key).toBe(body.record.displayKey);
    expect(JSON.stringify(body.record)).not.toContain(body.secretKey);
    expect([...state.rows.values()][0].createdById).toBe("user_admin");

    const listBody = await (await GET()).json();
    expect(JSON.stringify(listBody)).not.toContain(body.secretKey);
  });

  it("POST returns 503 when the database is disabled", async () => {
    state.enabled = false;
    const res = await POST(jsonRequest(listUrl, "POST", { name: "CI", scopes: ["posts:read"] }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Managed API keys unavailable (database/migration missing)" });
  });

  it("POST returns 503 when the ApiKey table is missing", async () => {
    state.failWith = missingTable;
    const res = await POST(jsonRequest(listUrl, "POST", { name: "CI", scopes: ["posts:read"] }));
    expect(res.status).toBe(503);
  });

  it("DELETE returns 401 without a session and 403 for tenantAdmin", async () => {
    authMock.mockResolvedValue(null);
    expect((await DELETE(jsonRequest(`${listUrl}/ck_1`, "DELETE"), deleteParams("ck_1"))).status).toBe(401);

    authMock.mockResolvedValue({ user: { id: "u3", role: "tenantAdmin" } });
    const res = await DELETE(jsonRequest(`${listUrl}/ck_1`, "DELETE"), deleteParams("ck_1"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  it("DELETE refuses env keys and returns 404 for unknown ids", async () => {
    expect((await DELETE(jsonRequest(`${listUrl}/env_sdk_token`, "DELETE"), deleteParams("env_sdk_token"))).status).toBe(
      400,
    );
    const res = await DELETE(jsonRequest(`${listUrl}/nope`, "DELETE"), deleteParams("nope"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "API key not found" });
  });

  it("DELETE revokes a managed key", async () => {
    const { record } = await issueApiKey({ name: "Revoke me", scopes: ["posts:read"] });
    const res = await DELETE(jsonRequest(`${listUrl}/${record.id}`, "DELETE"), deleteParams(record.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "API key revoked successfully" });
    expect(state.rows.get(record.id)!.status).toBe("REVOKED");
  });

  it("DELETE returns 503 when managed keys are unavailable", async () => {
    state.enabled = false;
    const res = await DELETE(jsonRequest(`${listUrl}/ck_1`, "DELETE"), deleteParams("ck_1"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Managed API keys unavailable (database/migration missing)" });
  });
});
