// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { SQLITE_SCHEMA, loadLocalEnv, resolvePlan } from "../../scripts/database/local-db.mjs";

const NODE = "/usr/bin/node-test";
const sqliteEnv = { DATABASE_URL: "file:./dev.db", PATH: "/bin" };

function plan(command: string, extraArgs: string[] = [], env: Record<string, string | undefined> = sqliteEnv) {
  return resolvePlan(command, extraArgs, env, { nodePath: NODE });
}

function argv(command: string, extraArgs: string[] = []) {
  const result = plan(command, extraArgs);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.steps.map((step) => [step.command, ...step.args]);
}

describe("local-db wrapper: command mapping", () => {
  it("setup generates the schema, resets via db push, generates the client and seeds", () => {
    expect(argv("setup")).toEqual([
      [NODE, "scripts/database/generate-sqlite-schema.mjs"],
      ["pnpm", "exec", "prisma", "db", "push", "--force-reset", "--skip-generate"],
      ["pnpm", "exec", "prisma", "generate"],
      ["pnpm", "prisma:seed"],
    ]);
  });

  it("generate regenerates the SQLite schema and client only", () => {
    expect(argv("generate")).toEqual([
      [NODE, "scripts/database/generate-sqlite-schema.mjs"],
      ["pnpm", "exec", "prisma", "generate"],
    ]);
  });

  it("dev runs next dev on port 3001 and forwards args", () => {
    expect(argv("dev")).toEqual([["pnpm", "exec", "next", "dev", "--port", "3001"]]);
    expect(argv("dev", ["--turbo"])).toEqual([["pnpm", "exec", "next", "dev", "--port", "3001", "--turbo"]]);
  });

  it("test runs vitest directly (bypassing pretest) and forwards args", () => {
    expect(argv("test")).toEqual([["pnpm", "exec", "vitest", "run"]]);
    expect(argv("test", ["src/lib", "-t", "x"])).toEqual([["pnpm", "exec", "vitest", "run", "src/lib", "-t", "x"]]);
  });

  it("e2e runs playwright and forwards args", () => {
    expect(argv("e2e", ["tests/e2e/pages-crud.spec.ts"])).toEqual([
      ["pnpm", "exec", "playwright", "test", "tests/e2e/pages-crud.spec.ts"],
    ]);
  });

  it("generate:mysql runs prisma generate", () => {
    expect(argv("generate:mysql")).toEqual([["pnpm", "exec", "prisma", "generate"]]);
  });

  it("points every SQLite command at the generated schema without mutating the input env", () => {
    const input = { ...sqliteEnv };
    for (const command of ["setup", "generate", "dev", "test", "e2e"]) {
      const result = plan(command, [], input);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.env.PRISMA_SCHEMA).toBe(SQLITE_SCHEMA);
        expect(result.env.DATABASE_URL).toBe("file:./dev.db");
      }
    }
    expect(input).toEqual(sqliteEnv);
  });

  it("rejects unknown or missing commands with usage", () => {
    for (const command of ["build", "start", ""]) {
      const result = plan(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.exitCode).toBe(1);
        expect(result.message).toContain("Usage: node scripts/database/local-db.mjs");
      }
    }
  });
});

describe("local-db wrapper: guards", () => {
  it("generate:mysql clears PRISMA_SCHEMA and skips the file: check", () => {
    const result = plan("generate:mysql", [], {
      DATABASE_URL: "mysql://root:root@localhost:3306/devlogia",
      PRISMA_SCHEMA: SQLITE_SCHEMA,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect("PRISMA_SCHEMA" in result.env).toBe(false);
      expect(result.env.DATABASE_URL).toBe("mysql://root:root@localhost:3306/devlogia");
    }
  });

  it("refuses a mysql:// DATABASE_URL for every SQLite command (and masks credentials)", () => {
    for (const command of ["setup", "generate", "dev", "test", "e2e"]) {
      const result = plan(command, [], { DATABASE_URL: "mysql://root:secret@localhost:3306/devlogia_test" });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.exitCode).toBe(1);
        expect(result.message).toMatch(/must be a SQLite file: URL/);
        expect(result.message).not.toContain("secret");
      }
    }
  });

  it("refuses when DATABASE_URL is unset", () => {
    const result = plan("dev", [], {});
    expect(result.ok).toBe(false);
  });
});

describe("local-db wrapper: env precedence", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "local-db-env-"));
  writeFileSync(path.join(dir, ".env"), 'DATABASE_URL="file:./dev.db"\nONLY_IN_DOTENV=yes\n');
  writeFileSync(
    path.join(dir, ".env.test"),
    'DATABASE_URL="mysql://root:root@localhost:3306/devlogia_test"\nONLY_IN_ENV_TEST=yes\n',
  );

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("loads .env without overriding variables that are already set", () => {
    const env: Record<string, string | undefined> = { ONLY_IN_DOTENV: "from-shell" };
    expect(loadLocalEnv(dir, env)).toBe(true);
    expect(env.DATABASE_URL).toBe("file:./dev.db");
    expect(env.ONLY_IN_DOTENV).toBe("from-shell");
  });

  it("keeps the .env DATABASE_URL when a child later loads .env.test (as playwright.config.ts does)", () => {
    const env: Record<string, string | undefined> = { PATH: process.env.PATH };
    loadLocalEnv(dir, env);

    const child = spawnSync(
      process.execPath,
      [
        "-e",
        'process.loadEnvFile(".env.test"); console.log(JSON.stringify({ url: process.env.DATABASE_URL, extra: process.env.ONLY_IN_ENV_TEST }))',
      ],
      { cwd: dir, env: env as NodeJS.ProcessEnv, encoding: "utf8" },
    );

    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({ url: "file:./dev.db", extra: "yes" });
  });

  it("reports a missing .env without touching the env", () => {
    const env: Record<string, string | undefined> = {};
    expect(loadLocalEnv(path.join(dir, "missing"), env)).toBe(false);
    expect(env).toEqual({});
  });
});
