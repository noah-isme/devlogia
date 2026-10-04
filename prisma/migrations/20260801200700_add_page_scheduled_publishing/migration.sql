-- Replace the boolean `published` flag on Page / PageRevision with
-- `status` + `publishedAt`, in three phases per table so no data is lost:
--   (a) add the new columns, (b) backfill from `published`, (c) drop `published`.
-- `status` stays VARCHAR here; 20261004120000_align_cms_status_enums converts
-- it to the PostStatus ENUM.

-- (a) AlterTable: add columns
ALTER TABLE `Page`
  ADD COLUMN `status` VARCHAR(191) NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN `publishedAt` DATETIME(3) NULL,
  ADD INDEX `Page_status_publishedAt_idx`(`status`, `publishedAt`);

-- (b) Backfill from `published`
UPDATE `Page` SET `status` = 'PUBLISHED', `publishedAt` = COALESCE(`publishedAt`, `updatedAt`) WHERE `published` = 1;
UPDATE `Page` SET `status` = 'DRAFT', `publishedAt` = NULL WHERE `published` = 0;

-- (c) AlterTable: drop the legacy flag
ALTER TABLE `Page` DROP COLUMN `published`;

-- (a) AlterTable: add columns (DEFAULT so existing rows never hold '')
ALTER TABLE `PageRevision`
  ADD COLUMN `status` VARCHAR(191) NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN `publishedAt` DATETIME(3) NULL;

-- (b) Backfill from `published`
UPDATE `PageRevision` SET `status` = 'PUBLISHED', `publishedAt` = COALESCE(`publishedAt`, `createdAt`) WHERE `published` = 1;
UPDATE `PageRevision` SET `status` = 'DRAFT', `publishedAt` = NULL WHERE `published` = 0;

-- (c) AlterTable: drop the legacy flag
ALTER TABLE `PageRevision` DROP COLUMN `published`;
