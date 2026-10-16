# ♻️ Secret Rotation Procedures

## Supabase Keys

1. Generate a new secret key via Supabase Dashboard → Settings → API Keys.
2. Update the following secrets in CI/CD and hosting provider:
   - `SUPABASE_URL`
   - `SUPABASE_SECRET_KEY`
3. Redeploy staging with `pnpm deploy:staging` and verify uploads.
4. Promote to production via `pnpm deploy:promote`.
5. Revoke the old keys in Supabase once both environments confirm `/api/ready`.

## NextAuth Secret

1. Generate a 32-byte secret: `openssl rand -base64 32`.
2. Update `NEXTAUTH_SECRET` for staging and production.
3. Deploy staging; user sessions will invalidate.
4. Promote to production; inform users about the logout event.

## Logtail Token

1. Issue a new source token in Logtail dashboard.
2. Update `LOGTAIL_TOKEN` in Vercel and GitHub Actions secrets.
3. Redeploy staging and ensure logs flow in the Logtail stream.
4. Promote to production.

## Sentry DSN

1. Create a new client key in Sentry → Project Settings → Client Keys.
2. Update `SENTRY_DSN` in environment settings.
3. Trigger a controlled test event from staging and verify that it reaches the replacement Sentry project/client key. The repository does not include a `sentry-cli` dependency or package script.
4. Deploy staging, then production.
5. Deactivate the old DSN in Sentry.

## Database Credentials

1. Rotate credentials in the managed MySQL provider.
2. Update `DATABASE_URL` everywhere (CI, staging, production).
3. Run `pnpm prisma migrate deploy` on staging.
4. Redeploy and verify `/api/health` latency metrics.
5. Promote to production.

## Audit Encryption Key

`AUDIT_ENCRYPTION_KEY` is the base64-encoded 32-byte AES-256-GCM key used by `src/lib/security/audit-encryption.ts` to encrypt `AIAuditLog.promptExcerpt`.

**Status: rotation currently has no effect.** The encryption is wired through the Prisma `$use` middleware in `src/lib/prisma.ts`, and `$use` does not exist on the installed `@prisma/client` 6.18.0. The app logs "skipping audit encryption middleware", stores excerpts in plaintext, and never reads this key. Changing it changes nothing until encryption is re-enabled (for example as a `$extends` query extension; see [`SECURITY.md`](../SECURITY.md#audit-logging)). The rest of this section describes the behaviour once it is active.

**Single key, no versioning.** `getKey()` reads one `AUDIT_ENCRYPTION_KEY`. Ciphertext is `v1:<iv>:<ciphertext>:<tag>`, where `v1` names the format, not the key. There is no key id, no list of old keys and no re-encryption routine in the repository. Consequently:

- After you replace the key, every excerpt encrypted with the old key fails to decrypt (the GCM tag check throws). Only rows written after the change are readable.
- If the variable is missing or is not a base64 32-byte value, writes throw.

Procedure that follows from the code:

1. Generate a key: `openssl rand -base64 32`.
2. Decide what to do with existing excerpts. They hold at most 200 characters of prompt text, and the `promptHash` column is unaffected. Either accept that old excerpts become unreadable, or decrypt them with the old key before rotating. The repository has no script for that; do it as a one-off operation and review it first. Take a database backup before touching rows (see [`BACKUP_RESTORE.md`](BACKUP_RESTORE.md)).
3. Keep the old key in your secret manager, labelled and dated, for as long as old rows or old backups need to be readable. Nothing else in the app can recover them.
4. Update `AUDIT_ENCRYPTION_KEY` for staging and production (Vercel and CI).
5. Deploy staging, trigger one AI action, and confirm the audit row is written without errors.
6. Promote to production.

On suspected leak, assume stored excerpts are exposed regardless of rotation (rotation does not re-protect old ciphertext), and rotate the key so new rows use a fresh one.

## Draft Preview Secret

`DRAFT_PREVIEW_SECRET` guards `/api/draft` (`src/app/api/draft/route.ts`). When unset, the route accepts the hardcoded default `devlogia-draft-secret-token`, which is also embedded in client code as the editor's fallback share link (`src/components/editor/Editor.tsx:271,282`).

1. Generate a secret: `openssl rand -base64 32`.
2. Set `DRAFT_PREVIEW_SECRET` for staging and production.
3. Deploy. The default token stops working. The editor's primary share link uses the signed per-post token from `/api/admin/posts/[id]/preview-token` (signed with `NEXTAUTH_SECRET`), so it is unaffected; its hardcoded fallback link will no longer open previews.
4. When rotating later, update the variable and redeploy; links built with the old value stop working.

Signed per-post preview tokens (`src/lib/cms/preview-token.ts`) use `NEXTAUTH_SECRET`, so rotating that secret also invalidates outstanding preview links.

Document every rotation in the change log and update affected runbooks if steps change.
