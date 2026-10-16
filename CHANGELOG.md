# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

Detailed historical release notes live in [docs/release-notes/](docs/release-notes/).

No git tags exist yet, so `[Unreleased]` covers everything committed after v1.0.1 (14 July 2026). `package.json` still reads `1.0.1`.

## [Unreleased]

### ⚠️ Upgrade notes

**Read this before deploying.** Production needs a specific order of steps, because the new migrations drop `Page.published` and the app serving production before the upgrade still selects it. Follow the [production migration runbook](docs/DEPLOYMENT.md#production-migration-runbook): back up, run the read-only pre-flight, build a staged deployment, run `pnpm prisma migrate deploy`, then promote immediately.

**Database migrations added since v1.0.1** (eight folders under `prisma/migrations/`, in apply order):

| Migration                                      | What it does                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20260722160000_add_comments_and_reactions`    | Creates `Comment` and `PostReaction`.                                                                                                                     |
| `20260722170000_add_bookmark_table`            | Creates `Bookmark`.                                                                                                                                       |
| `20260722180000_add_custom_seo_fields`         | Adds `seoTitle` to `Post` and `PostRevision`.                                                                                                             |
| `20260801185000_add_outbox_event`              | Creates `OutboxEvent`.                                                                                                                                    |
| `20260801200700_add_page_scheduled_publishing` | Adds `Page` and `PageRevision` `status` and `publishedAt`, backfills them from `published`, then **drops `Page.published` and `PageRevision.published`**. |
| `20260802000000_add_platform_beta_tables`      | Creates the beta platform tables, including `FederationIndex`.                                                                                            |
| `20261004120000_align_cms_status_enums`        | Converts `Post`, `PostRevision`, `Page` and `PageRevision` `status` to the `PostStatus` ENUM. Stray values are coerced to `DRAFT` first.                  |
| `20261004121000_add_api_key`                   | Creates `ApiKey` (SHA-256 `keyHash`, unique).                                                                                                             |

- `20260801200700` and `20260802000000` were rewritten in place (af583db). The earlier `20260802000000` failed on MySQL 8 (error 1101, `JSON ... DEFAULT '{}'`) and the earlier `20260801200700` turned every published page into a draft. A database that already attempted either one needs the [recovery procedure](docs/DEPLOYMENT.md#recovery-for-dbs-that-attempted-the-old-beta-migration) first; the runbook pre-flight aborts in that case.
- **Page status change.** The `Page.published` boolean is replaced by `status` and `publishedAt`. Rolling the app back with `vercel rollback` does not undo the migrations, and the previous app version fails on every Page query. Use the compatibility SQL in [docs/sql/rollback-page-published.sql](docs/sql/rollback-page-published.sql) (Part A after the rollback, Part B before redeploying); see [Emergency app rollback](docs/DEPLOYMENT.md#emergency-app-rollback). The `ApiKey` table, the widened `PostStatus` enum and the beta tables are additive and need no revert.
- **Node engine.** `engines.node` is now `22.x || 24.x`. Node 20 is no longer supported, and `.nvmrc` pins 24 for local use (e97a246).
- **Environment variables.** These are new in the env templates and change runtime behavior (263ee11, 968186a, 4efc048):
  - `BETA_MODULES`: comma list or `all`. When unset, all beta modules are on outside production and **off in production**, so gated pages and APIs return 404, including `/api/webhooks/stripe`. Set it explicitly if you ship workspaces, marketplace, federation, extensions or devportal.
  - `REDIS_REQUIRED`: defaults to true when `VERCEL_ENV=production`. A missing Redis is logged at startup and reported by `/api/health`.
  - `INTERNAL_REQUEST_SECRET`: the `x-devlogia-internal` rate-limit bypass now needs a timing-safe match and is off when this is unset.
  - `REDIS_RETRY_COOLDOWN_MS`: optional. Controls how long the Redis circuit breaker skips Redis after an error.
  - `CRON_SECRET`, `NEWS_PROVIDER`, `GNEWS_API_KEY`, `NEWS_API_KEY`, `NEWS_LANGUAGE`, `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_BASE_URL` and `AI_OPENAI_BASE_URL` were added to `.env.example` as features landed (97588d0, 113d847, 57e50ec, 3a51391).
- **Local development.** SQLite is now the default local flow and needs no Docker: set `DATABASE_URL="file:./dev.db"`, then `pnpm db:local`, `pnpm dev:local`, `pnpm test:local` and `pnpm test:e2e:local`. Prisma blocks the forced reset in `pnpm db:local` when an AI agent runs it, so a human must run it. CI and production stay on MySQL 8. `pnpm install` and `pnpm test` regenerate the MySQL client; rerun `pnpm db:local` before `pnpm dev:local`. Local services also moved to port 3001 (3faf612).
- **Credential rotation.** Two deleted verification scripts contained a hard-coded personal login. It remains in git history and must be rotated (a4c84d3).

### Added

- Scheduled publishing for posts and pages with a concurrency-safe worker, an `OutboxEvent` table, `pnpm outbox:process`, and the GitHub Actions workflows `scheduled-publishing.yml` and `process-outbox.yml` (016bda4).
- Revision API routes (list, detail, diff) for posts and pages, with a restore confirmation modal and diff preview in the editor and page manager (016bda4).
- `/api/cron/process-outbox`, which drains pending webhook delivery events (2dd1fdd).
- Beta platform routes and admin UI: `/api/workspaces/[id]` and its members route, `/api/plugins/[id]`, `/api/extensions/[id]`, AI extension and workspace managers, plus SDK client additions (2dd1fdd).
- Multi-language article translation (`/api/posts/translate`, `/api/ai/translate`) and a text-to-speech audio player (`/api/tts`) (97588d0).
- Comments and reactions on posts, bookmarks with a saved-posts page, custom SEO titles, a table of contents, related articles and reading time (97588d0).
- An editorial review queue and a command palette (97588d0).
- An admin API key manager. Managed keys are now `ApiKey` rows: stored as SHA-256 hashes with a display prefix and last four characters, with the plaintext returned once at creation, revoke as a status change, and `lastUsedAt` and `createdById` tracking. `tenantAdmin` can list keys but not issue them. Environment-defined keys are unchanged. When the table is missing, the admin page degrades and write routes return 503 (97588d0, 82519d8).
- An admin AI review assistant for posts (3a51391).
- Source-backed news drafting in the editor assistant, using GNews or NewsAPI (113d847).
- A Groq-compatible AI provider (57e50ec).
- Micro-interactions, scroll animations and interactive polish across the landing page (f7f1d24).
- `BETA_MODULES` feature flag that gates beta platform modules in the proxy, admin navigation, command palette and landing `/developers` links (968186a).
- Redis-backed webhook replay protection (`SET NX` with a TTL) and a Redis circuit breaker that fails open to memory (4efc048).
- A SQLite local database workflow without Docker (552b1d1).
- `scripts/database/verify-migrations.mjs`, a CI-only check that replays the migrations, verifies the upgrade path and backfills, and runs `migrate diff --exit-code` against the schema (af583db).
- A production migration runbook, emergency rollback SQL and an `ApiKeyAuth` scheme in the OpenAPI document (03e5f97).
- Shared helpers: `src/lib/api/responses.ts`, `src/lib/cms/slugs.ts` and `src/lib/cms/line-diff.ts`, with unit tests (612459d).
- Playwright specs for the admin console smoke test and sticky sidebar pinning, plus an E2E global setup and auth helper (a4c84d3, c26d797).

### Changed

- Documentation: added `docs/ARCHITECTURE.md` (components, data model, post/page transitions), `docs/AUTHORIZATION.md` (role × action matrix, route-level rules, known gaps) and this changelog. `SECURITY.md` gained vulnerability reporting, a threat model summary, data privacy and audit logging sections. `.env.example` and `.env.production.example` now cover every variable the code reads. README and CONTRIBUTING describe the OpenAPI spec as a curated subset, and the July migration audit is marked superseded ([doc audit 2026-10-16](docs/audits/DOC-AUDIT-2026-10-16.md)).
- `/api/docs/openapi.json` serves the in-memory OpenAPI document, the same source as `/api/openapi.json`, instead of reading `openapi.yaml` from disk at runtime.
- CI runs on Node 22 and 24 instead of 20 and 22, executes the migration SQL against the CI MySQL service, and runs advisory Lighthouse on pull requests (fac5058).
- `/api/og` runs on the default Node runtime instead of the deprecated Edge runtime (e97a246).
- Scheduled workflows run on Node 24 (e97a246).
- Routes use the shared response, slug, line-diff and rate-limit-header modules instead of local copies. Behavior is unchanged (07d5b08).
- The webhook tester is role-gated and rejects loopback, private, link-local and metadata targets at connect time (4efc048).
- Scope constants moved to a Prisma-free module so the client `ApiKeyManager` never bundles Prisma (82519d8).
- `ioredis` has no offline queue and uses short timeouts (4efc048).
- Page status is derived from `status === PUBLISHED`, `publishedAt` is preserved on re-save, and admin and export responses still include a derived `published` field (21e9088).
- Vercel `buildCommand` and framework configuration were simplified (5885296).
- OpenAPI generation is deterministic and `openapi.yaml` was regenerated (03e5f97).
- README, CONTRIBUTING, AGENTS and DEPLOYMENT docs were corrected for drift (03e5f97).
- The scheduled-publishing concurrency gap audit was refreshed (b387f42).
- Local services moved to port 3001 (3faf612).

### Fixed

- The Page `published` to `status` change is finished across routes, revisions, the sitemap, export, ETL and the page form. Previously `tsc` failed and the sitemap silently dropped every page (21e9088).
- Public `/api/pages` leaked draft pages; it now returns only published ones (21e9088).
- The ETL reads legacy pages with a raw `SELECT` and a pure, idempotent `mapLegacyPage()` that rejects invalid values (21e9088).
- Scheduled-publishing select syntax, client typings, the outbox count and a failing test mock (21e9088).
- Lint errors: unescaped entities and unused variables (21e9088).
- The `20260801200700` backfill, which turned every published page into a draft, and the `20260802000000` migration, which failed with MySQL error 1101 and omitted `FederationIndex` (af583db).
- Blog pagination now applies the cursor to the ordered query (647bfb3).
- MDX preview syntax errors are now shown in the editor (e75b85e).
- Vercel builds: `pnpm prisma` in `buildCommand` (d708c7c), then the explicit `prisma generate` was removed because `prisma.config.ts` depends on `dotenv/config` and `postinstall` already generates the client (6081b79).
- Playwright E2E failures, by aligning the test schema with the database (c26d797).

### Removed

- The `Page.published` and `PageRevision.published` columns, replaced by `status` and `publishedAt` (migration `20260801200700`).
- Node 20 support (e97a246).
- The Edge runtime for `/api/og` (e97a246).
- 11 one-off capture and verification scripts from `scripts/utils` (a4c84d3).
- `crons` from `vercel.json`, for Vercel Hobby plan compatibility. Scheduled work now relies on the GitHub Actions workflows (db90b4a, 016bda4).
- The in-memory managed API key store (82519d8).
- A dead `updateSchema` object in the workspace PATCH route (07d5b08).

### Security

- Managed API keys are stored only as SHA-256 hashes and are no longer lost on restart or unshared across serverless instances (82519d8).
- Replay protection and rate-limit state are shared through Redis (4efc048).
- The internal rate-limit bypass requires a timing-safe `INTERNAL_REQUEST_SECRET` match and is off when unset (4efc048).
- The webhook tester blocks server-side request forgery targets (4efc048).
- Public `/api/pages` no longer returns draft pages (21e9088).
- Beta endpoints, including the Stripe webhook, return 404 in production unless enabled in `BETA_MODULES` (968186a).
- A hard-coded personal login was removed from the repository tree. It is still in git history and must be rotated (a4c84d3).

## [1.0.1] - 2026-07-14 (dev)

CMS/blog release scope: admin auth, RBAC, post and page CRUD, media upload, public `/blog`, search, RSS, sitemap and OG images. Adds local E2E tooling (`pnpm dev:seed`, MySQL readiness checks), a production health endpoint, Vercel deployment templates and visual smoke screenshots. Tenant workspaces, marketplace, plugins, federation and the developer ecosystem remain beta. See [docs/release-notes/v1.0.1.md](docs/release-notes/v1.0.1.md).

## [1.0.0]

Stable release closing phases 1 to 3: stable Playwright CI, an auto-seeded E2E pipeline, and a database-less build guard. See [docs/release-notes/v1.0.0.md](docs/release-notes/v1.0.0.md).

## [1.0.0-rc]

Release candidate with multi-author RBAC, AI Assist, webhooks and audit logging, plus a stable Dockerized Playwright CI pipeline. See [docs/release-notes/v1.0.0-rc.md](docs/release-notes/v1.0.0-rc.md).
