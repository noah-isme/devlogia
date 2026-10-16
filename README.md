# Devlogia — Personal Blog CMS

> Where logic meets narrative. Devlogia is a Next.js publishing workspace for writing, managing, and presenting technical content.

![Devlogia landing page](docs/assets/preview/landing.png)

## Application preview

| Public journal                                                                  | Admin dashboard                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [![Public journal](docs/assets/preview/blog.png)](docs/assets/preview/blog.png) | [![Admin dashboard](docs/assets/preview/admin-dashboard.png)](docs/assets/preview/admin-dashboard.png) |

| MDX editor                                                                      | Mobile journal                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [![MDX editor](docs/assets/preview/editor.png)](docs/assets/preview/editor.png) | [![Mobile journal](docs/assets/preview/blog-mobile.png)](docs/assets/preview/blog-mobile.png) |

The curated screenshots come from `tests/e2e/visual-smoke.spec.ts`, captured with Playwright against the seeded production build on 14 July 2026. That spec writes 19 full-page desktop/mobile captures to `test-results/visual-smoke-*`; the selected production captures above live in `docs/assets/preview/` so they remain available outside Playwright artifacts.

## Release scope

The production release scope is the CMS/blog experience:

- Public landing page, journal, search, tags, archive, post detail, static pages, and newsletter page.
- **Automated Multi-Language MDX Translation**: Pipeline preserving code snippets and MDX tags while auto-translating posts into Indonesian, Spanish, French, German, Japanese, Chinese, and English (`/api/ai/translate` & `/api/posts/translate`).
- **Text-to-Speech (TTS) Audio Article Player**: Clean narration prose extraction, estimated reading duration, chapter generation, and glassmorphic Web Speech API player with playback speed controls (`0.75x`–`2.0x`) and animated audio waves (`/api/tts` & `<AudioArticlePlayer />`).
- **Editorial Approval Pipeline**: Structured multi-tier editorial approval workflow (`DRAFT` → `IN_REVIEW` → `CHANGES_REQUESTED` → `APPROVED` → `PUBLISHED` / `SCHEDULED`) with review queue dashboard (`/admin/reviews` & `/api/admin/posts/[id]/review`).
- **API Key & Access Token Manager**: Environment API key loading (`DEVPORTAL_SANDBOX_API_KEY`, `FEDERATION_API_KEY`, `DEVLOGIA_SDK_TOKEN`, `API_KEYS`), cryptographically secure scoped token issuance (`devlogia_sk_...`), scope validation, and Admin Console UI (`/admin/api-keys` & `/api/admin/api-keys`). Managed keys are stored in MySQL as SHA-256 hashes; the plaintext secret is shown once at issue time.
- Admin authentication, dashboard, RBAC, posts, pages, revisions, scheduled publishing, media, users, audit log, settings, and analytics.
- MDX editing with autosave, local recovery, preview, AI-assist controls, cover media, and tags.
- RSS, sitemap, Open Graph images, structured data, health/readiness endpoints, rate limiting, telemetry, and webhook revalidation.
- OpenAPI output and a beta developer portal/SDK foundation.

The checked-in beta SDK exports `DevlogiaSDK` with `feed`, `insights`, `federation`, `auth`, and `ai` modules, plus standalone webhook signature verification. Build it locally with `pnpm sdk:build`. Treat SDK methods that target beta platform routes as preview APIs and verify their corresponding route exists in the deployment before integrating.

## Stack

| Layer   | Implementation                                          |
| ------- | ------------------------------------------------------- |
| Web     | Next.js 16 App Router, React 19, Tailwind CSS 4         |
| Data    | Prisma 6.18, MySQL 8                                    |
| Auth    | NextAuth 4 credentials provider with JWT sessions & Scoped API Keys |
| Content | MDX through `next-mdx-remote`, remark, and rehype       |
| Audio   | Web Speech API & TTS cleaner narration engine           |
| Media   | Supabase Storage with a local `public/uploads` fallback |
| Tests   | Vitest, Testing Library, and Playwright                 |
| API     | App Router route handlers and a curated OpenAPI spec    |

## Quick start

Requirements: Node.js 22+ (`.nvmrc` pins 24; CI runs 22 and 24), pnpm 8+, and a Playwright-compatible browser for E2E tests. Docker is optional (only for the MySQL path below).

`package.json` declares `"engines": { "node": "22.x || 24.x" }`; that is what Vercel reads. `.nvmrc` is a convenience for local nvm users only.

### Local development with SQLite (default, no Docker)

```bash
pnpm install
cp .env.example .env
# in .env, set:
# DATABASE_URL="file:./dev.db"
pnpm db:local        # generate the SQLite schema + client, reset the DB, seed
pnpm dev:local       # next dev on http://localhost:3001
pnpm test:local      # Vitest against the SQLite client
pnpm test:e2e:local  # Playwright against the SQLite client
```

How it works:

- `pnpm db:sqlite:schema` (run by `pnpm db:local`) derives the gitignored `prisma/sqlite/schema.prisma` from `prisma/schema.prisma` (provider swapped to `sqlite`, `@db.*` attributes stripped). SQLite paths are relative to that generated schema, so `DATABASE_URL="file:./dev.db"` puts the database at `prisma/sqlite/dev.db`; after `pnpm db:local` that is the only DB file (nothing is created at the repo root).
- All `*:local` scripts go through `scripts/database/local-db.mjs`, which loads `.env`, refuses to run unless `DATABASE_URL` starts with `file:`, and sets `PRISMA_SCHEMA=prisma/sqlite/schema.prisma` for the child process. It needs no extra dependencies and works on Windows. Never set `PRISMA_SCHEMA` yourself in CI or Vercel; `prisma.config.ts` throws if it is set while `CI` or `VERCEL` is set.
- `pnpm db:local` runs `prisma db push --force-reset`. Prisma blocks that command when it is invoked by an AI agent, so a human must run `pnpm db:local`.
- `pnpm install` (`postinstall`) and `pnpm test` (`pretest`) regenerate the **MySQL** Prisma client (there is no `prebuild`). After either, rerun `pnpm db:local` (or `node scripts/database/local-db.mjs generate`) before `pnpm dev:local`. `pnpm prisma:generate:mysql` switches back to the MySQL client explicitly.
- SQLite uses `db push`, never the migration files. Parity caveats: text comparisons are case-sensitive on SQLite but case-insensitive under MySQL's default collation; enums are stored as TEXT and not enforced; `Decimal` and `Json` are stored as REAL/TEXT; there are no DB-side `ON UPDATE` timestamps. **CI MySQL is the authoritative gate** (it also runs `scripts/database/verify-migrations.mjs`).

### Local development with MySQL (optional, Docker)

```bash
pnpm install
cp .env.example .env   # keep the mysql:// DATABASE_URL
pnpm db:up             # Docker Compose MySQL 8
pnpm db:reset          # apply migrations + deterministic seed
pnpm dev
```

### Editorial AI review

To enable the advisory **AI Review** control for administrators in `/admin/reviews`, configure an OpenAI or OpenAI Responses-compatible provider:

```bash
AI_PROVIDER="openai"
AI_API_KEY="your-provider-key"
AI_MODEL="gpt-4o-mini"
# Optional for a compatible provider. It must expose a /responses endpoint.
AI_OPENAI_BASE_URL="https://api.example.com/v1"
```

AI feedback is advisory only. It does not alter a post's workflow status or publish it.

Groq is supported through its OpenAI-compatible Chat Completions API:

```bash
AI_PROVIDER="groq"
GROQ_API_KEY="your-groq-api-key"
GROQ_MODEL="llama-3.3-70b-versatile"
```

### Source-backed current-news drafting

Administrators can research and select dated sources in the post editor, then use **Draft from selected sources**. Configure exactly one news provider:

```bash
NEWS_PROVIDER="gnews" # or "newsapi"
GNEWS_API_KEY="your-gnews-key"
# NEWS_API_KEY="your-newsapi-key"
NEWS_LANGUAGE="en"
```

Search results are signed for 15 minutes. The draft endpoint accepts only selected URLs from that signed result and appends a `## Sources` section. Research and AI drafts remain advisory and require normal human review before publishing.



Open:

- Public site: <http://localhost:3001>
- Journal: <http://localhost:3001/blog>
- Admin login: <http://localhost:3001/admin/login>
- Editorial Review Queue: <http://localhost:3001/admin/reviews>
- API Keys & Access Tokens: <http://localhost:3001/admin/api-keys>
- Developer portal (beta): <http://localhost:3001/developers>

The deterministic seed creates these local accounts:

| Role                | Email                       | Password         |
| ------------------- | --------------------------- | ---------------- |
| Superadmin          | `owner@devlogia.test`       | `owner123`       |
| Admin               | `admin@devlogia.test`       | `admin123`       |
| Editor              | `editor@devlogia.test`      | `editor123`      |
| Writer              | `writer@devlogia.test`      | `writer123`      |
| Tenant admin (beta) | `tenantadmin@devlogia.test` | `tenantadmin123` |
| Viewer (beta)       | `viewer@devlogia.test`      | `viewer123`      |

Change all seeded credentials outside local/test environments.

## Project layout

```text
devlogia/
├── docs/                 Runbooks, release notes, audits, and preview assets
├── packages/sdk/         Beta TypeScript SDK source and build output
├── prisma/               MySQL schema, migrations, and deterministic seed
├── public/               Static assets and local upload fallback
├── scripts/              Database, deploy, reporting, and maintenance commands
├── src/app/              App Router pages and API route handlers
├── src/components/       Public, admin, editor, and developer-portal UI
├── src/lib/              Auth, CMS, security, AI translation, TTS, telemetry, and domain helpers
├── tests/e2e/            Playwright browser tests
└── openapi.yaml          OpenAPI snapshot of the curated public spec
```

See [docs/README.md](docs/README.md) for the documentation map, ownership, and historical-document policy.

## Main routes

Public routes:

- `/`, `/blog`, `/blog/[slug]`, `/blog/tags/[slug]`, `/blog/archive/[year]/[month]`
- `/[slug]` for published static pages, `/subscribe`, and tokenized post previews
- `/developers`, `/developers/docs/[...slug]`, `/developers/playground`, `/developers/submissions`, and `/developers/webhooks/tester` (beta)

Admin routes:

- `/admin/dashboard`, `/admin/posts`, `/admin/reviews`, `/admin/api-keys`, `/admin/pages`, `/admin/media`, `/admin/users`, and `/admin/audit`
- `/admin/analytics`, `/admin/insights`, `/admin/topics`, and `/admin/settings`
- `/admin/workspaces`, `/admin/federation`, `/admin/marketplace/revenue`, and `/admin/ai/extensions` (beta)

Operational/API routes:

- `/api/ai/translate` & `/api/posts/translate` perform multi-language MDX translation while keeping code blocks & tags intact.
- `/api/tts` extracts clean audio narration prose, estimated duration, and chapter breakdown for articles.
- `/api/admin/posts/[id]/review` & `/api/admin/reviews` manage the editorial review queue pipeline.
- `/api/admin/api-keys` & `/api/admin/api-keys/[id]` list, issue, and revoke scoped API keys and access tokens.
- `/api/health` reports component status, latency, version, schema state, and rate-limit diagnostics.
- `/api/ready` returns `503` during maintenance, database failure, or pending migrations.
- `/api/docs` renders the MDX-powered API reference.
- `/api/openapi.json` and `/api/docs/openapi.json` both serve the curated OpenAPI document from `src/lib/openapi/document.ts` (see [OpenAPI and SDK](#openapi-and-sdk)).
- `/api/rss`, `/api/sitemap`, and `/api/og` power discovery and social previews.
- `/api/workspaces` and `/api/workspaces/[id]` support tenant collaboration room management, including member assignments and presence metadata.
- `/api/plugins` and `/api/plugins/[id]` support marketplace plugin publishing and configuration updates.
- `/api/extensions` and `/api/extensions/[id]` support extension registration and lifecycle management.
- `/api/ai/extensions` supports tenant AI extension registry CRUD for writer/optimizer/SEO/summarizer capabilities.
- `/api/cron/process-outbox` reliably drains pending webhook delivery events.

## Configuration

Use `.env.example` as the complete local reference, `.env.test` for deterministic tests, and `.env.production.example` as the deployment checklist. Important groups are:

- Core: `DATABASE_URL`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `NEXT_PUBLIC_APP_URL`.
- Storage: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`.
- AI: `AI_PROVIDER`, model variables, provider keys, and rate-limit/TTL settings.
- Operations: `MAINTENANCE_MODE`, `RATE_LIMIT_REDIS_URL`/`REDIS_URL`, `REDIS_REQUIRED`, `SENTRY_*`, `LOGTAIL_TOKEN`, and CSP reporting.
- Optional/beta: analytics, newsletter, tenant, billing, federation, SDK, and developer-portal variables.
- Local SQLite only: `PRISMA_SCHEMA` (set automatically by `scripts/database/local-db.mjs`; never set it in CI or Vercel).

### Beta modules, Redis, and API keys

- `BETA_MODULES` gates the beta platform modules (`workspaces`, `marketplace`, `federation`, `extensions`, `devportal`). Set a comma list or `all`. When unset or empty, every module is enabled outside production (`NODE_ENV !== "production"`) and none in production; disabled modules return 404 from `src/proxy.ts` and their navigation links are hidden. Set it before building, because prerendered links may capture the build-time value. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#beta-platform-modules).
- `RATE_LIMIT_REDIS_URL` (preferred) or `REDIS_URL` backs rate limiting and webhook replay protection. An empty `RATE_LIMIT_REDIS_URL` falls through to `REDIS_URL`.
- `REDIS_REQUIRED` marks Redis as mandatory. It defaults to on when `VERCEL_ENV=production`; set `REDIS_REQUIRED=true` explicitly on any non-Vercel production host. When required Redis is missing, the app logs an error and `/api/health` reports `redis: error` (overall `degraded`); requests still succeed using per-instance memory.
- `REDIS_RETRY_COOLDOWN_MS` (optional, default `45000`) is how long the Redis circuit breaker stays open after a connect or command error before Redis is tried again.
- `INTERNAL_REQUEST_SECRET` enables the `x-devlogia-internal` rate-limit bypass header; the header is ignored when this is unset.
- Managed API keys issued from `/admin/api-keys` are stored in MySQL as SHA-256 hashes (`ApiKey` table); the plaintext `devlogia_sk_...` secret is shown once and cannot be recovered.

`AUTH_SECRET` is accepted as a compatibility override by NextAuth middleware, but `NEXTAUTH_SECRET` is the canonical key in the checked-in environment templates and is also required by CMS preview tokens.

When `DATABASE_URL` is absent, build-time read helpers return empty results so static/documentation builds can complete. Runtime mutations and database-backed pages still need a database (MySQL in CI and production, SQLite for local development).

## Common commands

| Command                              | Purpose                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `pnpm dev`                           | Start the Next.js development server                                      |
| `pnpm db:local`                      | Generate the SQLite schema/client, reset and seed `prisma/sqlite/dev.db`  |
| `pnpm dev:local` / `pnpm test:local` | Run the dev server or Vitest against the local SQLite database            |
| `pnpm test:e2e:local`                | Run Playwright against the local SQLite database                          |
| `pnpm prisma:generate:mysql`         | Switch the generated Prisma client back to MySQL                          |
| `pnpm build` / `pnpm start`          | Build and serve production output                                         |
| `pnpm lint`                          | Run ESLint with zero warnings allowed                                     |
| `pnpm typecheck`                     | Run TypeScript without emitting files                                     |
| `pnpm test` / `pnpm test:watch`      | Run Vitest once or in watch mode                                          |
| `pnpm test:e2e`                      | Run Playwright; the configured dev server starts automatically            |
| `pnpm test:e2e:full`                 | Start MySQL, reset/seed the test DB, then run all Playwright specs        |
| `pnpm db:up` / `pnpm db:down`        | Start or stop the optional Docker Compose MySQL services                  |
| `pnpm db:reset`                      | Reset the configured database with migrations and deterministic seed data |
| `pnpm db:backup` / `pnpm db:restore` | Create or restore a MySQL logical backup                                  |
| `pnpm openapi:generate`              | Regenerate `openapi.yaml` after API changes                               |
| `pnpm openapi:validate`              | Validate the checked-in OpenAPI schema                                    |
| `pnpm sdk:build` | Build the beta SDK into `packages/sdk/dist` |
| `pnpm posts:publish-scheduled` | Publish due scheduled posts idempotently |
| `pnpm outbox:process` | Drain pending outbox events for webhook delivery |

`package.json` is the canonical inventory for analytics, AI, billing, federation, tenant, deployment, and developer-portal scripts.

## Quality gates

Run the complete engineering gate before release:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e:full
```

Last local documentation audit (14 July 2026):

- `pnpm lint` — passed; it prints a non-blocking stale `baseline-browser-mapping` data notice.
- `pnpm typecheck` — passed.
- `pnpm test` — passed, 44 files / 133 tests.
- `pnpm build` — passed with documented non-blocking build warnings.
- Visual Playwright smoke — passed, 1/1 scenario with 19 screenshots.

The full Playwright suite should still be run for the target release environment. Visual artifacts are test output, not a substitute for functional E2E coverage.

## CMS workflow

- Posts support six states - `DRAFT`, `IN_REVIEW`, `CHANGES_REQUESTED`, `APPROVED`, `SCHEDULED`, and `PUBLISHED` - plus cursor pagination and filters. See the **Editorial Approval Pipeline** entry under [Release scope](#release-scope) for how posts move between them.
- Static pages use the same `status`/`publishedAt` fields; the page form still exposes a single published toggle, and only `PUBLISHED` pages with `publishedAt` in the past are served publicly.
- Successful post/page writes create revision snapshots; the admin UI can restore prior revisions.
- `pnpm posts:publish-scheduled` publishes due posts and records scheduled-worker audit metadata.
- Writers remain draft-only; higher roles receive publish/schedule capabilities according to RBAC. See [docs/AUTHORIZATION.md](docs/AUTHORIZATION.md) for the full role × action matrix and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for allowed status transitions.
- Media uses Supabase in configured deployments and local files during offline/CI flows.
- AI editor controls remain disabled when no provider is configured.

## OpenAPI and SDK

The OpenAPI spec is a **curated subset**, not a scan of every route handler. Paths are registered by hand in `src/lib/openapi/document.ts`; `pnpm openapi:generate` serializes that document to `openapi.yaml`, and both `/api/openapi.json` and `/api/docs/openapi.json` serve the same document. It currently covers 8 of the ~91 route handlers:

- `GET /api/auth/session`, `GET /api/posts`, `GET /api/pages`, `GET /api/rss`, `GET /api/sitemap`, `GET /api/analytics`, `POST /api/uploadthing`, `GET /api/openapi.json`

Everything else is undocumented in the spec. That includes search, comments, reactions, subscribe, TTS, translation, AI, health/readiness, the beta platform routes (workspaces, extensions, plugins, federation, billing, devportal), and all `/api/admin/*` routes. `openapi:validate` checks that the spec is well formed, not that it is complete. Read the route handler under `src/app/api` for any path not in the list.

When you add or change a route that external clients should use, register it in `src/lib/openapi/document.ts`, then:

```bash
pnpm openapi:generate
pnpm openapi:validate
```

See [Release scope](#release-scope) for the SDK surface; [docs/SDK_GUIDE.md](docs/SDK_GUIDE.md) lists SDK methods whose routes do not exist yet.

## Operations and security

- Architecture, data model, and post lifecycle: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Roles and permissions: [docs/AUTHORIZATION.md](docs/AUTHORIZATION.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Deployment: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- Operations: [docs/OPERATIONS.md](docs/OPERATIONS.md)
- Backup and restore: [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md)
- Security: [SECURITY.md](SECURITY.md)
- Authentication troubleshooting: [docs/AUTH_TROUBLESHOOTING.md](docs/AUTH_TROUBLESHOOTING.md)

Never commit real secrets or production seed credentials. Rotate `NEXTAUTH_SECRET` deliberately because doing so invalidates active JWT sessions and CMS preview tokens.

## License

MIT © 2025–2026 Devlogia contributors.
