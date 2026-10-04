#!/usr/bin/env node
/**
 * Local SQLite development wrapper (no Docker, no extra dependencies, Windows-safe).
 *
 *   node scripts/database/local-db.mjs <command> [...args]
 *
 * Loads `.env` (never overriding variables that are already set, so `.env` wins over the
 * `.env.test` MySQL URL that playwright.config.ts loads later), refuses to run unless
 * DATABASE_URL is a `file:` URL, points Prisma at the generated SQLite schema through
 * PRISMA_SCHEMA and runs the requested command with inherited stdio.
 *
 * `generate:mysql` is the explicit switch back to the MySQL client: it clears PRISMA_SCHEMA
 * and skips the `file:` check.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

export const SQLITE_SCHEMA = "prisma/sqlite/schema.prisma";
const GENERATOR_SCRIPT = "scripts/database/generate-sqlite-schema.mjs";

export const COMMANDS = ["setup", "generate", "dev", "test", "e2e", "generate:mysql"];

export const USAGE = [
  "Usage: node scripts/database/local-db.mjs <command> [...args]",
  "",
  "Commands:",
  "  setup           generate the SQLite schema, reset the DB (db push), generate the client, seed",
  "  generate        generate the SQLite schema and the SQLite Prisma client",
  "  dev             next dev --port 3001 against the SQLite DB",
  "  test            vitest run (extra args are forwarded)",
  "  e2e             playwright test (extra args are forwarded)",
  "  generate:mysql  switch back: regenerate the MySQL Prisma client (clears PRISMA_SCHEMA)",
].join("\n");

/**
 * Loads a dotenv file into `env` without overriding keys that are already set
 * (same semantics as `process.loadEnvFile`). Returns false when the file does not exist.
 *
 * @param {string} filePath
 * @param {Record<string, string | undefined>} env
 */
export function loadEnvFileInto(filePath, env) {
  if (!existsSync(filePath)) {
    return false;
  }
  const parsed = parseEnv(readFileSync(filePath, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) {
      env[key] = value;
    }
  }
  return true;
}

/**
 * Loads `<cwd>/.env` into `env` (if present). Called before anything else so `.env`
 * takes precedence over `.env.test`, which only fills keys that are still unset.
 *
 * @param {string} cwd
 * @param {Record<string, string | undefined>} env
 */
export function loadLocalEnv(cwd, env) {
  return loadEnvFileInto(path.join(cwd, ".env"), env);
}

/**
 * Resolves a command into the environment and the ordered list of processes to run.
 * Pure: never spawns, never mutates `baseEnv`.
 *
 * @param {string | undefined} commandName
 * @param {string[]} [extraArgs]
 * @param {Record<string, string | undefined>} [baseEnv]
 * @param {{ nodePath?: string }} [options]
 * @returns {{ ok: true, env: Record<string, string | undefined>, steps: Array<{ command: string, args: string[] }> }
 *   | { ok: false, exitCode: number, message: string }}
 */
export function resolvePlan(commandName, extraArgs = [], baseEnv = process.env, { nodePath = process.execPath } = {}) {
  if (!commandName || !COMMANDS.includes(commandName)) {
    const prefix = commandName ? `Unknown command "${commandName}".\n\n` : "";
    return { ok: false, exitCode: 1, message: `${prefix}${USAGE}` };
  }

  const env = { ...baseEnv };

  if (commandName === "generate:mysql") {
    delete env.PRISMA_SCHEMA;
    return { ok: true, env, steps: [{ command: "pnpm", args: ["exec", "prisma", "generate", ...extraArgs] }] };
  }

  const databaseUrl = env.DATABASE_URL ?? "";
  if (!databaseUrl.startsWith("file:")) {
    const shown = databaseUrl ? databaseUrl.replace(/\/\/[^@/]*@/, "//***@") : "(unset)";
    return {
      ok: false,
      exitCode: 1,
      message: [
        `local-db: refusing to run "${commandName}": DATABASE_URL must be a SQLite file: URL, got ${shown}.`,
        'Set DATABASE_URL="file:./dev.db" in .env (the DB is created at prisma/sqlite/dev.db).',
      ].join("\n"),
    };
  }

  env.PRISMA_SCHEMA = SQLITE_SCHEMA;

  const generateSchema = { command: nodePath, args: [GENERATOR_SCRIPT] };
  const prismaGenerate = { command: "pnpm", args: ["exec", "prisma", "generate"] };

  /** @type {Record<string, Array<{ command: string, args: string[] }>>} */
  const plans = {
    setup: [
      generateSchema,
      { command: "pnpm", args: ["exec", "prisma", "db", "push", "--force-reset", "--skip-generate"] },
      prismaGenerate,
      { command: "pnpm", args: ["prisma:seed"] },
    ],
    generate: [generateSchema, prismaGenerate],
    dev: [{ command: "pnpm", args: ["exec", "next", "dev", "--port", "3001", ...extraArgs] }],
    // Invokes vitest directly on purpose: `pnpm test` would run `pretest`, which regenerates the MySQL client.
    test: [{ command: "pnpm", args: ["exec", "vitest", "run", ...extraArgs] }],
    e2e: [{ command: "pnpm", args: ["exec", "playwright", "test", ...extraArgs] }],
  };

  return { ok: true, env, steps: plans[commandName] };
}

function runStep(step, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(step.command, step.args, {
      cwd,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });

    const forward = (signal) => {
      if (!child.killed) {
        child.kill(signal);
      }
    };
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);

    const cleanup = () => {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
    };

    child.on("error", (error) => {
      cleanup();
      console.error(`local-db: failed to start ${step.command}: ${error.message}`);
      resolve(1);
    });
    child.on("close", (code, signal) => {
      cleanup();
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

export async function main(argv = process.argv.slice(2), { cwd, env = process.env } = {}) {
  const repoRoot = cwd ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const [commandName, ...extraArgs] = argv;

  loadLocalEnv(repoRoot, env);

  const plan = resolvePlan(commandName, extraArgs, env);
  if (!plan.ok) {
    console.error(plan.message);
    return plan.exitCode;
  }

  for (const step of plan.steps) {
    const exitCode = await runStep(step, { cwd: repoRoot, env: plan.env });
    if (exitCode !== 0) {
      console.error(`local-db: "${[step.command, ...step.args].join(" ")}" exited with code ${exitCode}`);
      return exitCode;
    }
  }
  return 0;
}

const executedDirectly = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;

if (executedDirectly) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
