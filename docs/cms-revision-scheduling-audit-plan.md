# CMS revisions and scheduled publishing audit

Last verified: **4 October 2026**.

## Scope

This document tracks the implemented CMS/blog revision and scheduling slice: `Post`, `Page`, editor autosave, admin APIs, audit entries, the scheduled publisher, and related tests. Marketplace, workspaces, federation, tenants, and AI extensions remain outside this audit.

## Implemented

### Revision storage

- `PostRevision` and `PageRevision` are defined in `prisma/schema.prisma`.
- Migration `20260711130000_cms_priority2` creates both tables, indexes them by parent/time, and adds parent foreign keys.
- Successful post/page creates and updates call snapshot helpers in `src/lib/cms/revisions.ts`.
- Revision reasons are `autosave`, `manual`, `publish`, or `restore`.
- Post snapshots include title, slug, summary, MDX, cover, status, and publish time. Page snapshots include title, slug, MDX, `status`, and `publishedAt`.

### Restore flow

- `POST /api/admin/posts/[id]/revisions/[revisionId]/restore` restores a post snapshot, creates a new `restore` snapshot, and writes `post:restore_revision` to `AuditLog`.
- `POST /api/admin/pages/[id]/revisions/[revisionId]/restore` restores a page snapshot, creates a new `restore` snapshot, and writes `page:restore_revision` to `AuditLog`.
- The post editor and page manager display recent revisions, provide an in-editor line diff against the current draft, and expose restore controls.
- Restore helpers reject revision IDs that do not belong to the requested parent record.
- Both post and page restores create a resulting `restore` snapshot and write their respective audit entries.

### Scheduled publishing

- `Post.status` supports `DRAFT`, `IN_REVIEW`, `CHANGES_REQUESTED`, `APPROVED`, `SCHEDULED`, and `PUBLISHED`; `publishedAt` stores the due time.
- `pnpm posts:publish-scheduled` runs `scripts/utils/publish-scheduled.ts`.
- `publishDueScheduledPosts` selects up to 50 due scheduled posts ordered by due time. For each post it runs a transaction that publishes it with an update conditioned on `status: "SCHEDULED"`, writes `post:publish` with `source: scheduled-worker`, and records an `OutboxEvent` for webhook delivery. It notifies search engines once per non-empty batch.
- `pnpm outbox:process` (and `/api/cron/process-outbox`) drains pending outbox events and delivers the outbound webhooks, so publication and delivery recover independently.
- Filtering by `SCHEDULED` makes repeated runs idempotent for records already published.
- The editor exposes status and publish-time inputs. RBAC continues to keep writers draft-only.

### Tests

- Unit coverage verifies due-post publication and its audit/webhook behavior.
- Revision helper tests verify snapshot/restore behavior.
- Playwright covers post lifecycle and editor behavior, while visual smoke captures current editor views.

## Known gaps

- No Vercel Cron is declared (it was removed for Hobby-plan compatibility). Scheduling runs in GitHub Actions instead: `.github/workflows/scheduled-publishing.yml` runs every 15 minutes and either POSTs to `SCHEDULER_TARGET_URL` with `CRON_SECRET` or, when that secret is empty, runs `pnpm posts:publish-scheduled`; `.github/workflows/process-outbox.yml` runs `pnpm outbox:process` every 5 minutes. GitHub's scheduled runs can be delayed, so publication is not minute-accurate.
- Pages now store `status`/`publishedAt` (migration `20260801200700_add_page_scheduled_publishing`), but the page form still exposes only a published toggle and the scheduled worker publishes posts only, so pages cannot be scheduled from the UI.
- Revisions have an in-editor line diff, but there is no standalone revision-detail/history endpoint and no diff between two arbitrary stored revisions.
- Restore actions apply immediately from both the revision list and diff view. They do not require an explicit confirmation.
- ~~Scheduled publishing is not concurrency-safe.~~ Resolved: publication, the audit entry, and the `OutboxEvent` are written in one transaction, and the update is conditioned on `status: "SCHEDULED"`, so a concurrent worker that loses the race publishes nothing and writes no duplicate audit entry or webhook event.
- Scheduled publishing has narrow unit coverage and no browser flow for future scheduled post → authenticated worker invocation → public journal visibility.

## Recommended next work

1. Monitor the `scheduled-publishing` and `process-outbox` workflow runs (exit status and published/processed counts).
2. Add an E2E flow for future scheduled post → due worker run → public visibility, including a second worker invocation.
3. Add explicit restore confirmation and, if needed, a standalone revision history/detail comparison view.
4. Consider scheduled publication for pages only if the product needs parity with posts.

## Release check

Before enabling scheduled publication in an environment:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e:full
```

Also execute the scheduler once against a seeded non-production database and confirm that only due `SCHEDULED` posts transition to `PUBLISHED`.
