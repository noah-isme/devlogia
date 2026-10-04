import crypto from "node:crypto";

import { logger } from "@/lib/logger";
import { isDatabaseEnabled, prisma } from "@/lib/prisma";
import {
  AVAILABLE_SCOPES,
  maskKey,
  type ApiKeyRecord,
  type ApiKeyScope,
} from "@/lib/security/api-key-scopes";

export { AVAILABLE_SCOPES, maskKey };
export type { ApiKeyRecord, ApiKeyScope };

const SECRET_PREFIX = "devlogia_sk_";
const MANAGED_UNAVAILABLE_MESSAGE = "Managed API keys unavailable (database/migration missing)";
const KNOWN_SCOPES = new Set<string>(AVAILABLE_SCOPES.map((entry) => entry.scope));

/**
 * Thrown when managed (database-backed) keys cannot be read or written because the
 * database is disabled or the ApiKey table has not been migrated yet.
 */
export class ManagedKeysUnavailableError extends Error {
  constructor(message = MANAGED_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "ManagedKeysUnavailableError";
  }
}

type ManagedApiKeyRow = {
  id: string;
  name: string;
  keyPrefix: string;
  keyLast4: string;
  scopes: unknown;
  status: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
};

function hashSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex");
}

function isMissingTableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2021"
  );
}

function normalizeScopes(value: unknown): ApiKeyScope[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((scope): scope is ApiKeyScope => typeof scope === "string" && KNOWN_SCOPES.has(scope));
}

function toRecord(row: ManagedApiKeyRow): ApiKeyRecord {
  const displayKey = `${row.keyPrefix}…${row.keyLast4}`;
  return {
    id: row.id,
    name: row.name,
    key: displayKey,
    displayKey,
    scopes: normalizeScopes(row.scopes),
    source: "managed",
    status: row.status === "REVOKED" ? "revoked" : "active",
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  };
}

function rethrowUnavailable(error: unknown): never {
  if (isMissingTableError(error)) {
    throw new ManagedKeysUnavailableError();
  }
  throw error;
}

/**
 * Loads API keys defined in environment variables.
 */
export function getEnvApiKeys(): ApiKeyRecord[] {
  const envKeys: ApiKeyRecord[] = [];

  // 1. Sandbox API Key
  if (process.env.DEVPORTAL_SANDBOX_API_KEY) {
    const rawKey = process.env.DEVPORTAL_SANDBOX_API_KEY;
    envKeys.push({
      id: "env_sandbox_key",
      name: "DevPortal Sandbox API Key (ENV)",
      key: rawKey,
      displayKey: maskKey(rawKey),
      scopes: ["posts:read", "ai:use"],
      source: "env",
      status: "active",
      createdAt: new Date().toISOString(),
      expiresAt: null,
      lastUsedAt: null,
    });
  }

  // 2. Federation API Key
  if (process.env.FEDERATION_API_KEY) {
    const rawKey = process.env.FEDERATION_API_KEY;
    envKeys.push({
      id: "env_federation_key",
      name: "Federation Network Key (ENV)",
      key: rawKey,
      displayKey: maskKey(rawKey),
      scopes: ["federation:sync", "posts:read"],
      source: "env",
      status: "active",
      createdAt: new Date().toISOString(),
      expiresAt: null,
      lastUsedAt: null,
    });
  }

  // 3. SDK Token
  if (process.env.DEVLOGIA_SDK_TOKEN) {
    const rawKey = process.env.DEVLOGIA_SDK_TOKEN;
    envKeys.push({
      id: "env_sdk_token",
      name: "Devlogia SDK Access Token (ENV)",
      key: rawKey,
      displayKey: maskKey(rawKey),
      scopes: ["posts:read", "posts:write", "analytics:read"],
      source: "env",
      status: "active",
      createdAt: new Date().toISOString(),
      expiresAt: null,
      lastUsedAt: null,
    });
  }

  // 4. Custom Env API Keys (JSON or CSV format)
  if (process.env.DEVLOGIA_API_KEYS || process.env.API_KEYS) {
    const customKeysRaw = process.env.DEVLOGIA_API_KEYS || process.env.API_KEYS || "";
    try {
      if (customKeysRaw.startsWith("[")) {
        const parsed = JSON.parse(customKeysRaw) as Array<{ name?: string; key: string; scopes?: ApiKeyScope[] }>;
        parsed.forEach((item, idx) => {
          if (item.key) {
            envKeys.push({
              id: `env_custom_${idx}`,
              name: item.name || `Custom Env Key #${idx + 1}`,
              key: item.key,
              displayKey: maskKey(item.key),
              scopes: item.scopes ?? ["posts:read"],
              source: "env",
              status: "active",
              createdAt: new Date().toISOString(),
              expiresAt: null,
              lastUsedAt: null,
            });
          }
        });
      } else {
        customKeysRaw.split(",").forEach((keyStr, idx) => {
          const trimmed = keyStr.trim();
          if (trimmed) {
            envKeys.push({
              id: `env_custom_${idx}`,
              name: `Env Key #${idx + 1}`,
              key: trimmed,
              displayKey: maskKey(trimmed),
              scopes: ["posts:read", "posts:write"],
              source: "env",
              status: "active",
              createdAt: new Date().toISOString(),
              expiresAt: null,
              lastUsedAt: null,
            });
          }
        });
      }
    } catch {
      // Fallback ignore parse errors
    }
  }

  return envKeys;
}


/**
 * Returns environment and managed API keys plus whether managed keys could be loaded.
 * `managedUnavailable` is true when the database is disabled or the ApiKey table is missing.
 */
export async function getAllApiKeysWithStatus(): Promise<{ keys: ApiKeyRecord[]; managedUnavailable: boolean }> {
  const envKeys = getEnvApiKeys();
  if (!isDatabaseEnabled) {
    return { keys: envKeys, managedUnavailable: true };
  }

  try {
    const rows = (await prisma.apiKey.findMany({ orderBy: { createdAt: "desc" } })) as ManagedApiKeyRow[];
    return { keys: [...envKeys, ...rows.map(toRecord)], managedUnavailable: false };
  } catch (error) {
    if (isMissingTableError(error)) {
      logger.warn("ApiKey table missing; listing environment API keys only");
      return { keys: envKeys, managedUnavailable: true };
    }
    throw error;
  }
}

/**
 * Returns all environment and managed API keys. Managed keys never expose plaintext.
 */
export async function getAllApiKeys(): Promise<ApiKeyRecord[]> {
  const { keys } = await getAllApiKeysWithStatus();
  return keys;
}

/**
 * Issues a new scoped API key. Only the SHA-256 hash is stored; the plaintext
 * secret is returned once.
 */
export async function issueApiKey(options: {
  name: string;
  scopes: ApiKeyScope[];
  expiresDays?: number | null;
  createdById?: string | null;
}): Promise<{ record: ApiKeyRecord; secretKey: string }> {
  if (!isDatabaseEnabled) {
    throw new ManagedKeysUnavailableError();
  }

  const secretKey = `${SECRET_PREFIX}${crypto.randomBytes(24).toString("hex")}`;
  const scopes = normalizeScopes(options.scopes);
  const createdAt = new Date();
  const expiresAt =
    options.expiresDays && options.expiresDays > 0
      ? new Date(createdAt.getTime() + options.expiresDays * 24 * 60 * 60 * 1000)
      : null;

  try {
    const row = (await prisma.apiKey.create({
      data: {
        name: options.name.trim() || "API Key",
        keyHash: hashSecret(secretKey),
        keyPrefix: secretKey.slice(0, 7),
        keyLast4: secretKey.slice(-4),
        scopes: scopes.length > 0 ? scopes : ["posts:read"],
        status: "ACTIVE",
        createdById: options.createdById ?? null,
        createdAt,
        expiresAt,
      },
    })) as ManagedApiKeyRow;
    return { record: toRecord(row), secretKey };
  } catch (error) {
    rethrowUnavailable(error);
  }
}

/**
 * Revokes an active managed API key. Returns false when no active key matched.
 */
export async function revokeApiKey(id: string): Promise<boolean> {
  if (!isDatabaseEnabled) {
    throw new ManagedKeysUnavailableError();
  }

  try {
    const result = await prisma.apiKey.updateMany({
      where: { id, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    return result.count > 0;
  } catch (error) {
    rethrowUnavailable(error);
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function checkRecord(
  record: ApiKeyRecord,
  requiredScope?: ApiKeyScope,
): { valid: boolean; record?: ApiKeyRecord; reason?: string } {
  if (record.status !== "active") {
    return { valid: false, reason: "Invalid or revoked API key" };
  }
  if (record.expiresAt && new Date(record.expiresAt).getTime() < Date.now()) {
    return { valid: false, reason: "API key has expired" };
  }
  if (requiredScope && !record.scopes.includes("admin:full") && !record.scopes.includes(requiredScope)) {
    return { valid: false, reason: `API key lacks required scope: ${requiredScope}` };
  }
  return { valid: true, record };
}

/**
 * Verifies if an incoming API key string is valid and possesses the required scope.
 */
export async function verifyApiKey(
  key: string,
  requiredScope?: ApiKeyScope,
): Promise<{ valid: boolean; record?: ApiKeyRecord; reason?: string }> {
  const candidate = key?.trim();
  if (!candidate) {
    return { valid: false, reason: "Missing API key" };
  }

  const envMatch = getEnvApiKeys().find((record) => constantTimeEquals(record.key, candidate));
  if (envMatch) {
    return checkRecord(envMatch, requiredScope);
  }

  if (!isDatabaseEnabled) {
    return { valid: false, reason: "Invalid or revoked API key" };
  }

  let row: ManagedApiKeyRow | null;
  try {
    row = (await prisma.apiKey.findUnique({ where: { keyHash: hashSecret(candidate) } })) as ManagedApiKeyRow | null;
  } catch (error) {
    if (isMissingTableError(error)) {
      return { valid: false, reason: "Invalid or revoked API key" };
    }
    throw error;
  }

  if (!row) {
    return { valid: false, reason: "Invalid or revoked API key" };
  }

  const result = checkRecord(toRecord(row), requiredScope);
  if (!result.valid || !result.record) {
    return result;
  }

  const usedAt = new Date();
  const apiKeyId = row.id;
  prisma.apiKey
    .update({ where: { id: apiKeyId }, data: { lastUsedAt: usedAt } })
    .catch((error: unknown) => {
      logger.warn({ err: error, apiKeyId }, "Failed to record API key lastUsedAt");
    });

  return { valid: true, record: { ...result.record, lastUsedAt: usedAt.toISOString() } };
}
