// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { toSqliteSchema, writeSqliteSchema } from "../../scripts/database/generate-sqlite-schema.mjs";

const repoRoot = path.resolve(__dirname, "..", "..");
const prismaBin = path.join(repoRoot, "node_modules", ".bin", process.platform === "win32" ? "prisma.cmd" : "prisma");

const FIXTURE = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "mysql"
  url      = env("DATABASE_URL")
}

enum Status {
  DRAFT
  PUBLISHED
}

model Product {
  id       String  @id @default(cuid()) @db.VarChar(191)
  name     String  @db.VarChar(191)
  body     String  @db.Text
  price    Decimal @db.Decimal(10, 2)
  status   Status  @default(DRAFT)
  tags     Json    @default("[]")
  settings Json?   @default("{}")
  extra    Json?
}
`;

const workDir = mkdtempSync(path.join(tmpdir(), "sqlite-schema-"));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("generate-sqlite-schema", () => {
  it("flips the provider and strips every @db attribute", () => {
    const output = toSqliteSchema(FIXTURE);

    expect(output).toContain('provider = "sqlite"');
    expect(output).not.toContain('provider = "mysql"');
    expect(output).not.toMatch(/@db\./);
    expect(output).toContain('provider = "prisma-client-js"');
    expect(output).toContain('url      = env("DATABASE_URL")');
    expect(output).toMatch(/price\s+Decimal\s*\n/);
  });

  it("quotes Json string defaults as DB-generated SQL literals", () => {
    const output = toSqliteSchema(FIXTURE);

    expect(output).toContain(`tags     Json    @default(dbgenerated("'[]'"))`);
    expect(output).toContain(`settings Json?   @default(dbgenerated("'{}'"))`);
    expect(output).not.toMatch(/Json\??\s+@default\("/);
  });

  it("refuses an input without a mysql datasource", () => {
    expect(() => toSqliteSchema(FIXTURE.replace('"mysql"', '"postgresql"'))).toThrow(/provider = "mysql"/);
  });

  it("writes a schema that passes prisma validate", () => {
    writeFileSync(path.join(workDir, "input.prisma"), FIXTURE);
    const outputPath = writeSqliteSchema({ input: "input.prisma", output: "sqlite/schema.prisma", cwd: workDir });

    expect(readFileSync(outputPath, "utf8")).toContain('provider = "sqlite"');

    const stdout = execFileSync(prismaBin, ["validate", "--schema", outputPath], {
      cwd: workDir,
      // cwd is outside the repo, so prisma.config.ts is not loaded and --schema is authoritative.
      env: { ...process.env, DATABASE_URL: "file:./dev.db" },
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    expect(stdout).toMatch(/is valid/);
  }, 60_000);
});

