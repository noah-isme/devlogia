import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const SQLITE_SCHEMA = "prisma/sqlite/schema.prisma";

function loadLocalEnv() {
  // `.env` first (same precedence as scripts/database/local-db.mjs): loadEnvFile never overrides
  // variables that are already set, so the shell wins over `.env`, which wins over `.env.test`.
  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  if (!process.env.DATABASE_URL && existsSync(".env.test")) {
    process.loadEnvFile(".env.test");
  }
}

function run(command: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32" });
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
      } else {
        resolve();
      }
    });
    child.on("error", reject);
  });
}

async function main() {
  loadLocalEnv();

  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

  if (process.env.DATABASE_URL?.startsWith("file:")) {
    // SQLite (local only): migrations are MySQL SQL, so push the generated schema instead.
    if (!process.env.PRISMA_SCHEMA) {
      process.env.PRISMA_SCHEMA = SQLITE_SCHEMA;
    }
    if (process.env.PRISMA_SCHEMA === SQLITE_SCHEMA) {
      await run(process.execPath, ["scripts/database/generate-sqlite-schema.mjs"]);
    }

    // No --skip-generate: the seed below needs a client generated for the SQLite provider.
    console.log(`\n🗄️  Resetting SQLite database via prisma db push (${process.env.PRISMA_SCHEMA})...`);
    await run(pnpm, ["exec", "prisma", "db", "push", "--force-reset"]);
  } else {
    console.log("\n🗄️  Resetting database via Prisma migrations...");
    await run(pnpm, ["prisma", "migrate", "reset", "--force", "--skip-generate"]);
  }

  console.log("\n🌱 Reseeding deterministic fixtures...");
  await run(pnpm, ["prisma:seed"]);

  console.log("\n✅ Database reset complete.");
}

main().catch((error) => {
  console.error("Database reset failed", error);
  process.exit(1);
});
