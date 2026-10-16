# Contributing to Devlogia

Thanks for helping improve Devlogia! This guide outlines the expectations for contributors and the quickest path to a green PR.

## 🧭 Project workflow

1. **Install dependencies**
   ```bash
   pnpm install
   ```
2. **Copy environment defaults and create the local database** (SQLite, no Docker)
   ```bash
   cp .env.example .env
   # set DATABASE_URL="file:./dev.db" in .env
   pnpm db:local
   ```
   Prisma blocks the forced reset inside `pnpm db:local` when an AI agent runs it, so run this step yourself. Prefer MySQL? Keep the `mysql://` URL and run `pnpm db:up && pnpm db:reset` instead (requires Docker).
3. **Start the dev server**
   ```bash
   pnpm dev:local   # or `pnpm dev` on the MySQL path
   ```

See the root [README](README.md#quick-start) for how the SQLite flow works and its parity caveats.

Admin credentials are seeded automatically (e.g. `owner@devlogia.test` / `owner123`).

## 🌿 Branching & commits

- Use the provided feature branches when possible (`feature/ux-polish`, `feature/api-docs`, `feature/perf-improve`, `feature/devx`).
- Keep commits focused; reference user stories or issues in the message body when relevant.

## ✅ Pre-PR checklist

Run the same commands that GitHub Actions executes:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

If you added or changed a route that external clients use, register it in `src/lib/openapi/document.ts` (the spec is a curated subset, not generated from every route handler), then regenerate the OpenAPI bundle and commit it:

```bash
pnpm openapi:generate
```

For major UI updates, capture a screenshot and attach it to the PR.

## 🧪 Testing tips

- `pnpm test` executes the Vitest suite with coverage. Its `pretest` hook regenerates the MySQL Prisma client; use `pnpm test:local` to run Vitest against the SQLite client, and rerun `pnpm db:local` before `pnpm dev:local` after a plain `pnpm test`.
- `pnpm test:e2e` runs the Playwright specs. You do not need a separate dev server: `playwright.config.ts` starts one automatically (`next dev` locally, `pnpm start` in CI). The prerequisite is a seeded database:
  - SQLite: `pnpm db:local`, then `pnpm test:e2e:local`.
  - MySQL: `pnpm db:up && pnpm db:reset && pnpm test:e2e`.
- CI runs against MySQL 8 and is the authoritative gate; a green local SQLite run does not guarantee a green CI run.
- `pnpm analyze` builds the Next.js bundle with the analyzer enabled — helpful when working on performance issues.

## 🗄️ Database utilities

- `pnpm db:local` regenerates the SQLite schema and client, resets `prisma/sqlite/dev.db`, and seeds it.
- `pnpm db:reset` drops, migrates, and re-seeds the configured database (for a `file:` URL it uses `prisma db push --force-reset` instead of migrations). Use it whenever you need a clean slate.
- `pnpm db:up` / `pnpm db:down` manage the optional Docker Compose MySQL 8 stack.

## 📦 OpenAPI outputs

- `openapi.yaml` is a serialized snapshot of the curated document in `src/lib/openapi/document.ts`; `/api/openapi.json` and `/api/docs/openapi.json` both serve that same document, and CI uploads `openapi.yaml` to SwaggerHub.
- The spec covers only the routes registered in `document.ts` (see [README → OpenAPI and SDK](README.md#openapi-and-sdk)). Regenerate with `pnpm openapi:generate` after changing it; `pnpm openapi:validate` checks validity, not coverage.
- Permission changes must update [docs/AUTHORIZATION.md](docs/AUTHORIZATION.md) alongside `src/lib/rbac.ts`.

Happy shipping! 🚀
