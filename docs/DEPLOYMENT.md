# Deployment Playbook

## Release Scope

The active production release scope is the CMS/blog application:

- Public landing page and `/blog` article index.
- Post detail pages, published static pages, RSS, sitemap, and OG image generation.
- Admin login, dashboard, post/page CRUD, media upload, user/RBAC management, and analytics views.
- Playwright E2E coverage for auth, publishing, media, public blog discovery, and visual smoke screenshots.

Do not treat AI recommendations, marketplace billing, plugins/extensions, tenant workspaces, federation, or developer ecosystem workflows as production release scope yet. Those modules are present as beta/foundation code and need complete UI flows and E2E coverage before promotion. Workspaces, marketplace, federation, extensions, and the developer portal are switched off in production by default; see [Beta Platform Modules](#beta-platform-modules).

## Environments

| Environment | URL                            | Notes                                                           |
| ----------- | ------------------------------ | --------------------------------------------------------------- |
| Local       | `http://localhost:3001`        | SQLite (`pnpm db:local`) or optional Docker MySQL; stub storage |
| Staging     | `https://staging.devlogia.app` | Mirrors production topology with managed MySQL + Supabase       |
| Production  | `https://devlogia.app`         | Customer-facing                                                 |

Ensure staging and production share the same Prisma schema and Supabase bucket policies. Environment variables are defined in `.env.production.example` and managed via Vercel environment settings.

## Required Environment Variables

See `.env.example` for the complete list. `deploy:staging` currently requires all of these values to be non-empty:

```
DATABASE_URL
NEXT_PUBLIC_APP_URL
SUPABASE_URL
SUPABASE_SECRET_KEY
SUPABASE_STORAGE_BUCKET
SENTRY_DSN
LOGTAIL_TOKEN
RATE_LIMIT_REDIS_URL
```

The application itself also requires `NEXTAUTH_URL` and a strong `NEXTAUTH_SECRET` for authentication and preview tokens. The staging script does not currently validate those two keys, so verify them separately before deployment.

Leave beta platform integrations disabled unless they are explicitly being tested in a non-production environment.

### Redis

`RATE_LIMIT_REDIS_URL` (or `REDIS_URL`) backs rate limiting and webhook replay protection. `REDIS_REQUIRED` defaults to on when `VERCEL_ENV=production`, which covers our hosting (production runs on Vercel). A production deployment that does **not** run on Vercel must set `REDIS_REQUIRED=true` explicitly. When required Redis is missing, the app logs an error at startup and `/api/health` reports `redis: error` (overall `degraded`). It keeps serving with per-instance in-memory limits; `/api/ready` does not check Redis. After any Redis connect or command error, a circuit breaker skips Redis for `REDIS_RETRY_COOLDOWN_MS` (default 45000 ms).

## Staging Deployment

```
pnpm deploy:staging -- --staging https://staging.devlogia.app
```

The script validates its required environment, then performs linting, unit tests, build, OpenAPI validation, a database backup, and Playwright smoke tests. It prepares the package but does not deploy or prompt; run the platform-specific deployment command afterwards.

After deployment:

1. Hit `/api/_version` and `/api/health` to confirm the new build and schema version.
2. Run targeted CMS/blog end-to-end tests (`pnpm test:e2e` or `pnpm test:e2e:full` against the staging database).
3. Inspect the Playwright HTML report and all 19 visual smoke captures. Curated examples and the regeneration command are documented in the [root README](../README.md).
4. Ensure Logtail and Sentry receive sample events.

## Production Promotion

```
pnpm deploy:promote -- --staging https://staging.devlogia.app
```

This script checks staging readiness, logs version metadata, takes a production snapshot, and prints alias-promotion guidance. It does not change the production alias itself.

Post-promotion checklist:

1. `curl -fsSL https://devlogia.app/api/ready` should return HTTP 200.
2. Disable `MAINTENANCE_MODE` if it was enabled.
3. Verify primary CMS/blog flows: login, create/edit post, upload media, publish post, browse `/blog`, RSS, sitemap, and OG image.
4. Monitor alerts defined in `ALERTS.md` for 24–48 hours.

## Current Release Blockers

- Migrations now cover every model in `schema.prisma`: the backfilled `20260801200700_add_page_scheduled_publishing`, the rewritten `20260802000000_add_platform_beta_tables`, `20261004120000_align_cms_status_enums`, and `20261004121000_add_api_key`. CI runs `scripts/database/verify-migrations.mjs` against its MySQL 8 service: it replays the migrations, checks Page/Post data through the upgrade, and diffs the result against the schema. Its first CI run is the authoritative check; the SQL has not been executed against any other MySQL instance.
- Full E2E remains the final promotion gate for each target environment, because it validates database reset/seed, browser flows, and visual smoke output against that environment.

The local documentation audit on 14 July 2026 passed lint, typecheck, 44 Vitest files / 133 tests, production build, and the visual Playwright smoke scenario. Those results validate the repository state only; rerun the gate against each release candidate and target environment.

## Production migration runbook

Use this order for the release that ships the migrations above. The ordering is our own reasoning about this schema change, not something Vercel documents.

Why the window matters: `20260801200700` drops `Page.published`. As soon as `prisma migrate deploy` finishes, the app version currently serving production (whose Prisma client still selects `published`) fails on **every** Page query - `/[slug]` static pages, the sitemap, `/api/pages`, and admin pages - until the new deployment is promoted. Keep the time between steps 5 and 6 as short as possible. The reverse also holds: new code serving before `migrate deploy` cannot read the new columns, and the admin API-key routes answer `503` until the `ApiKey` table exists.

1. **Back up.** Run `pnpm db:backup` against production (see [BACKUP_RESTORE.md](BACKUP_RESTORE.md)).
2. **Read-only pre-flight.**
   ```sql
   SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at;
   ```
   plus `pnpm prisma migrate status`. **Abort** if `20260801200700_add_page_scheduled_publishing` or `20260802000000_add_platform_beta_tables` is already recorded in any state; that database needs the [recovery procedure](#recovery-for-dbs-that-attempted-the-old-beta-migration) first.
3. **Size the ENUM change.**
   ```sql
   SELECT COUNT(*), SUM(LENGTH(contentMdx)) FROM PostRevision;
   SELECT COUNT(*), SUM(LENGTH(contentMdx)) FROM Post;
   ```
   The new `PostStatus` values are appended, so MySQL 8 applies the `Post`/`PostRevision` change as INSTANT. `Page`/`PageRevision` change from VARCHAR to ENUM, a COPY rebuild, but those tables are small.
4. **Build without promoting.** Set every production env var first (including `BETA_MODULES`, see below), then build a staged production deployment:
   ```bash
   vercel deploy --prod --skip-domain
   ```
   This builds with the Production environment variables but does not assign the production domains (the deployment is "Staged"). Note its URL. Do **not** use a preview deployment here: promoting a preview triggers a full rebuild with production env vars, which stretches the outage window to a whole build.
5. **Migrate.** With `DATABASE_URL` pointing at production: `pnpm prisma migrate deploy`.
6. **Promote immediately.**
   ```bash
   vercel promote <staged-deployment-url>
   ```
   Promoting a staged production deployment does not rebuild. `vercel promote` waits up to 3 minutes by default (`--timeout`). A deployment that has already been promoted cannot be promoted again; use `vercel rollback` instead.
7. **Verify.** `/api/ready` returns 200, `/api/health` is `ok` (or `degraded` only for an expected component), and a published static page, `/api/sitemap`, and `/admin/pages` load.

See Vercel's docs for the CLI behaviour above: [`vercel deploy`](https://vercel.com/docs/cli/deploy), [`vercel promote`](https://vercel.com/docs/cli/promote), and [promoting a deployment](https://vercel.com/docs/deployments/promoting-a-deployment).

### Emergency app rollback

`vercel rollback` (or re-aliasing the previous deployment) does **not** undo database migrations. The previous app version still reads and writes `Page.published`, so after rolling the app back it fails on Page queries until the column exists again.

The compatibility SQL lives in [`docs/sql/rollback-page-published.sql`](sql/rollback-page-published.sql). It is a reference for an operator, not a Prisma migration, and nothing runs it automatically.

- **Part A** (run after the app rollback): re-adds `published` to `Page` and `PageRevision`, fills it from `status`, and gives `PageRevision.status` a `DEFAULT 'DRAFT'` because the old code inserts revisions without a status.
- **Part B** (run before redeploying the new version and before the next `prisma migrate deploy`): copies edits made under the old code back into `status`/`publishedAt`, drops the temporary default, then drops `published` again. Skipping the re-sync loses every page publish/unpublish made while the old version was live; skipping the drop leaves the schema out of line with the migration history.

The extra `ApiKey` table, the widened `PostStatus` enum, and the beta tables are additive and do not need reverting for an app rollback.

### Recovery for DBs that attempted the old beta migration

The original `20260802000000_add_platform_beta_tables` used `JSON ... DEFAULT '{}'`, which MySQL 8 rejects (error 1101) after the first statement has already created `Tenant`. Any database that attempted it needs:

```bash
pnpm prisma migrate resolve --rolled-back 20260802000000_add_platform_beta_tables
```

```sql
DROP TABLE Tenant;
```

Then **restore that database from a backup or reset it** before `prisma migrate deploy`. The original `20260801200700` that ran before it dropped `published` without a backfill, so page publish state cannot be reconstructed in place.

Development MySQL databases that applied the original `20260801200700` fail its checksum under `prisma migrate dev` because the file has been edited. Reset them with `pnpm db:reset`.

## Beta Platform Modules

`BETA_MODULES` (plain server env var) controls which beta modules a deployment exposes. Implementation: `src/lib/feature-flags.ts`, enforced in `src/proxy.ts`.

| Module        | Path prefixes                                                                         |
| ------------- | ------------------------------------------------------------------------------------- |
| `workspaces`  | `/admin/workspaces`, `/api/workspaces`, `/api/collab`                                 |
| `marketplace` | `/admin/marketplace`, `/api/billing`, `/api/webhooks/stripe`                          |
| `federation`  | `/admin/federation`, `/api/federation`                                                |
| `extensions`  | `/admin/ai`, `/api/plugins`, `/api/extensions`, `/api/ai/extensions`, `/api/ai/usage` |
| `devportal`   | `/developers`, `/api/devportal`, `/internal`, `/api/internal`                         |

Semantics:

- A comma-separated list of module names (case-insensitive), or `all`. Unknown names are ignored.
- Unset or empty: every module is enabled outside production (`NODE_ENV !== "production"`) and **none** in production. Remember that `pnpm start`, CI e2e, and Vercel previews also run with `NODE_ENV=production`; `.env.test` and `.env.ci` set `BETA_MODULES=all`.
- A disabled module's paths return 404 from the proxy (JSON `{ "error": "Not Found" }` for API paths, an empty body for pages), with the usual security headers. The gate is evaluated per request at runtime.
- Navigation links to disabled modules (admin console nav, public footer, landing page, command palette) are hidden. Those links read `BETA_MODULES` when the page renders, so on prerendered pages the value can be fixed at build time. **Set `BETA_MODULES` in Vercel before building** and redeploy after changing it.
- Every other `/api/ai/*` route (for example writer, outline, SEO) and AI recommendations are not gated.

Caveats:

- Stripe: `/api/billing/webhook` and `/api/webhooks/stripe` sit under `marketplace`. With marketplace disabled, Stripe webhook deliveries get 404 (Stripe retries for several days). Enable `marketplace` before turning on Stripe webhooks.
- Developer portal: the routes that the `pnpm devportal:*` scripts seed or check (`/developers`, the playground, and the webhook tester at `/api/devportal/webhooks/test`) return 404 in production unless `BETA_MODULES` includes `devportal`. The scripts themselves only print configuration and seed in-memory data; they make no HTTP calls.

## Rollback

Follow `ROLLOUT.md` for blue/green rollback instructions. In brief:

1. Re-point the traffic alias to the previous deployment.
2. Restore the pre-deploy database snapshot via `pnpm db:restore`, or, for the Page `published` change only, apply the compatibility SQL described in [Emergency app rollback](#emergency-app-rollback). Re-pointing the alias alone does not undo migrations.
3. Re-run smoke tests.
4. Capture incident notes and update `OPERATIONS.md`.

Keep this playbook updated whenever deployment tooling or infrastructure changes.
