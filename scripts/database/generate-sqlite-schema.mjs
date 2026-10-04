#!/usr/bin/env node
/**
 * Derives a SQLite Prisma schema for local development from the canonical
 * MySQL schema (`prisma/schema.prisma`).
 *
 * - swaps the datasource provider from "mysql" to "sqlite"
 * - strips every native type attribute (`@db.VarChar(191)`, `@db.Text`, ...)
 * - rewrites `Json @default("{}")` to `Json @default(dbgenerated("'{}'"))`: Prisma 6 emits the
 *   string default unquoted on SQLite (`DEFAULT {}`), which SQLite rejects; a quoted DB default
 *   keeps the field optional on create and stores the same JSON text
 * - keeps `url = env("DATABASE_URL")`, so `DATABASE_URL="file:./dev.db"`
 *   resolves to `prisma/sqlite/dev.db` (SQLite paths are relative to the schema)
 *
 * The output (`prisma/sqlite/schema.prisma`) is gitignored and must never be
 * edited by hand. CI and production always use `prisma/schema.prisma` (MySQL).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_INPUT = "prisma/schema.prisma";
export const DEFAULT_OUTPUT = "prisma/sqlite/schema.prisma";

const PROVIDER_PATTERN = /(provider\s*=\s*)"mysql"/;
const NATIVE_TYPE_PATTERN = /\s@db\.[A-Za-z]+(\([^)]*\))?/g;
const JSON_FIELD_LINE_PATTERN = /^(\s*\w+\s+Json\??(?:\s.*)?)$/gm;
const STRING_DEFAULT_PATTERN = /@default\("((?:[^"\\]|\\.)*)"\)/;

function quoteJsonDefaults(source) {
  return source.replace(JSON_FIELD_LINE_PATTERN, (line) =>
    line.replace(STRING_DEFAULT_PATTERN, (_match, raw) => {
      const value = raw.replace(/\\(.)/g, "$1").replaceAll("'", "''");
      return `@default(dbgenerated(${JSON.stringify(`'${value}'`)}))`;
    }),
  );
}

const HEADER = [
  "// GENERATED FILE - DO NOT EDIT.",
  "// Derived from prisma/schema.prisma by scripts/database/generate-sqlite-schema.mjs",
  "// for local SQLite development only. CI and production use the MySQL schema.",
  "",
].join("\n");

/**
 * @param {string} source contents of the MySQL schema
 * @returns {string} SQLite schema contents
 */
export function toSqliteSchema(source) {
  if (!PROVIDER_PATTERN.test(source)) {
    throw new Error('generate-sqlite-schema: no `provider = "mysql"` datasource found in the input schema');
  }

  const converted = quoteJsonDefaults(
    source.replace(PROVIDER_PATTERN, '$1"sqlite"').replace(NATIVE_TYPE_PATTERN, ""),
  );
  return `${HEADER}${converted}`;
}

/**
 * @param {{ input?: string; output?: string; cwd?: string }} [options]
 * @returns {string} absolute path of the written schema
 */
export function writeSqliteSchema({ input = DEFAULT_INPUT, output = DEFAULT_OUTPUT, cwd = process.cwd() } = {}) {
  const inputPath = path.resolve(cwd, input);
  const outputPath = path.resolve(cwd, output);
  const converted = toSqliteSchema(readFileSync(inputPath, "utf8"));
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, converted);
  return outputPath;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--input" || arg === "--output") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`generate-sqlite-schema: missing value for ${arg}`);
      }
      options[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`generate-sqlite-schema: unknown argument ${arg}`);
    }
  }
  return options;
}

const executedDirectly = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;

if (executedDirectly) {
  try {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const written = writeSqliteSchema({ ...parseArgs(process.argv.slice(2)), cwd: repoRoot });
    console.log(`SQLite schema written to ${path.relative(repoRoot, written)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
