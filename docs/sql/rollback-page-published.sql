-- Emergency app rollback: Page.published compatibility shim (MySQL 8).
--
-- Reference only. This file is NOT a Prisma migration, is never run by
-- `prisma migrate deploy`, and must only be executed by hand by an operator
-- following docs/DEPLOYMENT.md "Emergency app rollback".
--
-- Context: migration 20260801200700_add_page_scheduled_publishing replaces the
-- boolean `published` column on Page / PageRevision with `status` +
-- `publishedAt`. The previous app version (before feature/website-hardening)
-- still selects and writes `published`, so after `vercel rollback` it fails on
-- every Page query. `vercel rollback` does NOT undo database migrations.
--
-- Take a backup (`pnpm db:backup`) before running either part.

-- ---------------------------------------------------------------------------
-- PART A - run after rolling the app back to the previous version.
-- Re-adds `published` so the previous Prisma client can read and write pages.
-- ---------------------------------------------------------------------------

ALTER TABLE `Page` ADD COLUMN `published` BOOLEAN NOT NULL DEFAULT false;
UPDATE `Page` SET `published` = (`status` = 'PUBLISHED');

ALTER TABLE `PageRevision` ADD COLUMN `published` BOOLEAN NOT NULL DEFAULT false;
UPDATE `PageRevision` SET `published` = (`status` = 'PUBLISHED');

-- The previous app inserts PageRevision rows without `status`; the migrated
-- column is NOT NULL with no default, so give it one while the old code runs.
ALTER TABLE `PageRevision` ALTER COLUMN `status` SET DEFAULT 'DRAFT';

-- ---------------------------------------------------------------------------
-- PART B - roll forward. Run BEFORE redeploying the new app version and
-- before the next `prisma migrate deploy`.
-- Copies edits made under the old code (which only touched `published`) back
-- into `status` / `publishedAt`, then removes the shim so the schema matches
-- the migration history again.
-- ---------------------------------------------------------------------------

-- UPDATE `Page`
--   SET `status` = IF(`published`, 'PUBLISHED', 'DRAFT'),
--       `publishedAt` = IF(`published`, COALESCE(`publishedAt`, `updatedAt`), NULL);
-- UPDATE `PageRevision`
--   SET `status` = IF(`published`, 'PUBLISHED', 'DRAFT'),
--       `publishedAt` = IF(`published`, COALESCE(`publishedAt`, `createdAt`), NULL);
--
-- ALTER TABLE `PageRevision` ALTER COLUMN `status` DROP DEFAULT;
-- ALTER TABLE `Page` DROP COLUMN `published`;
-- ALTER TABLE `PageRevision` DROP COLUMN `published`;
