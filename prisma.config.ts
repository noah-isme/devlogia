import "dotenv/config";
import { defineConfig } from "prisma/config";

// PRISMA_SCHEMA selects the local SQLite schema (prisma/sqlite/schema.prisma), set only by
// scripts/database/local-db.mjs. CI and Vercel must always build against the MySQL schema.
const schemaOverride = process.env.PRISMA_SCHEMA;
if (schemaOverride && (process.env.VERCEL || process.env.CI)) {
  throw new Error("PRISMA_SCHEMA override is not allowed in CI/Vercel builds");
}

const schemaPath = schemaOverride ?? "prisma/schema.prisma";
const usesSqliteSchema = schemaOverride?.includes("sqlite") ?? false;

const rawDatabaseUrl = process.env.DATABASE_URL ?? "fake://stub";
const fallbackDatasourceUrl = usesSqliteSchema
  ? "file:./static.db"
  : "mysql://stub:stub@127.0.0.1:3306/devlogia_static";
const datasourceUrl = rawDatabaseUrl.startsWith("fake://") ? fallbackDatasourceUrl : rawDatabaseUrl;

export default defineConfig({
  schema: schemaPath,
  migrations: {
    path: "prisma/migrations",
  },
  engine: "classic",
  datasource: {
    url: datasourceUrl,
  },
});
