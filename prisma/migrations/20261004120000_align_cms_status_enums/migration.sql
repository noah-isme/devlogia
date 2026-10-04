-- Align CMS status columns and personalization defaults with prisma/schema.prisma.
--
-- 1. Post / PostRevision: widen ENUM('DRAFT','PUBLISHED','SCHEDULED') with the
--    review states. Existing values keep their positions and the new ones are
--    appended, so MySQL 8 applies this as an INSTANT metadata change.
-- 2. Page / PageRevision: convert `status` from VARCHAR(191) to the same ENUM
--    (table rebuild; these tables are small). Out-of-range values are coerced
--    to 'DRAFT' first so the MODIFY cannot fail on existing rows.
-- 3. UserProfile / ContentVector / user_content_affinity: drop the
--    `updatedAt` DB default (the schema uses @updatedAt, set by Prisma client).
--
-- Foreign-key cascade drift on the personalization tables is resolved in the
-- schema (onDelete: Cascade), so no FK statements are needed here.
--
-- Reversibility: step 2 is reversible by MODIFY back to VARCHAR(191); step 1
-- is reversible only while no row holds an appended value (rows in the review
-- states would have to be coerced first); step 3 can be restored with
-- ALTER COLUMN `updatedAt` SET DEFAULT CURRENT_TIMESTAMP(3).

-- Coerce out-of-range Page / PageRevision statuses before the ENUM conversion
UPDATE `Page` SET `status` = 'DRAFT' WHERE `status` NOT IN ('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED');
UPDATE `PageRevision` SET `status` = 'DRAFT' WHERE `status` NOT IN ('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED');

-- AlterTable
ALTER TABLE `Post` MODIFY `status` ENUM('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED') NOT NULL DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE `PostRevision` MODIFY `status` ENUM('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED') NOT NULL;

-- AlterTable
ALTER TABLE `Page` MODIFY `status` ENUM('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED') NOT NULL DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE `PageRevision` MODIFY `status` ENUM('DRAFT', 'PUBLISHED', 'SCHEDULED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED') NOT NULL;

-- AlterTable
ALTER TABLE `UserProfile` ALTER COLUMN `updatedAt` DROP DEFAULT;

-- AlterTable
ALTER TABLE `ContentVector` ALTER COLUMN `updatedAt` DROP DEFAULT;

-- AlterTable
ALTER TABLE `user_content_affinity` ALTER COLUMN `updatedAt` DROP DEFAULT;
