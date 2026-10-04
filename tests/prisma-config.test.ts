// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// dotenv is resolved by Prisma's config loader, not by the app; stub it so the repo's .env
// cannot leak into these assertions.
vi.mock("dotenv/config", () => ({}));

const KEYS = ["PRISMA_SCHEMA", "CI", "VERCEL", "DATABASE_URL"] as const;
const env = process.env as Record<string, string | undefined>;
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};

async function importConfig() {
  vi.resetModules();
  const mod = await import("../prisma.config");
  return mod.default as unknown as { schema?: string; datasource?: { url?: string } };
}

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = env[key];
    delete env[key];
  }
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) {
      delete env[key];
    } else {
      env[key] = saved[key];
    }
  }
});

describe("prisma.config.ts", () => {
  it("throws when PRISMA_SCHEMA is set in CI", async () => {
    process.env.PRISMA_SCHEMA = "prisma/sqlite/schema.prisma";
    process.env.CI = "1";
    await expect(importConfig()).rejects.toThrow("PRISMA_SCHEMA override is not allowed in CI/Vercel builds");
  });

  it("throws when PRISMA_SCHEMA is set on Vercel", async () => {
    process.env.PRISMA_SCHEMA = "prisma/sqlite/schema.prisma";
    process.env.VERCEL = "1";
    await expect(importConfig()).rejects.toThrow("PRISMA_SCHEMA override is not allowed in CI/Vercel builds");
  });

  it("uses the MySQL schema in CI when no override is set", async () => {
    process.env.CI = "1";
    process.env.DATABASE_URL = "fake://build";
    const config = await importConfig();
    expect(config.schema).toBe("prisma/schema.prisma");
    expect(config.datasource?.url).toBe("mysql://stub:stub@127.0.0.1:3306/devlogia_static");
  });

  it("selects the SQLite schema and a file: stub URL locally", async () => {
    process.env.PRISMA_SCHEMA = "prisma/sqlite/schema.prisma";
    process.env.DATABASE_URL = "fake://build";
    const config = await importConfig();
    expect(config.schema).toBe("prisma/sqlite/schema.prisma");
    expect(config.datasource?.url).toBe("file:./static.db");
  });
});
