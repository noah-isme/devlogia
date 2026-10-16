# 🔐 Security Hardening Guide

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub private vulnerability reporting for [noah-isme/devlogia](https://github.com/noah-isme/devlogia): open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue, pull request, or discussion for a security problem, and do not post exploit details in public until a fix is available.

Include the affected route or file, the steps to reproduce, the impact you observed, and the commit or version you tested. Maintainers aim to acknowledge reports promptly and will coordinate a fix and disclosure with you. This project does not run a bug bounty.

**Supported versions:** the latest `main`. Older tags and release branches do not receive security fixes.

## HTTP Security Headers

The proxy (`src/proxy.ts`) applies these headers to responses it handles:

- `Content-Security-Policy`: self-only defaults, HTTPS/data images, HTTPS media, inline styles/scripts, local fonts, restricted frames/base/forms, and an optional `report-uri`. Development/CI also allow eval and WebSocket sources for Next.js tooling.
- `Strict-Transport-Security`: `max-age=63072000; includeSubDomains; preload`
- `X-Frame-Options`: `DENY`
- `X-Content-Type-Options`: `nosniff`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=()`

Set `CSP_REPORT_URI` to a collector URL (e.g. Sentry or Report URI) to capture violations.

## Authentication & RBAC

- Admin routes live under `/admin`. The middleware requires an authenticated NextAuth session before routing.
- RBAC logic resides in `src/lib/rbac.ts`. Audit all admin mutations to call `assertCan` with the proper resource context.
- Session cookies must be marked `Secure` and `HttpOnly` (NextAuth does this by default in production).
- Sign-in uses the NextAuth credentials provider with bcrypt password hashes and JWT sessions (`src/lib/auth.ts`). The `jwt` callback re-reads the user's role and `isActive` flag from the database, so deactivating a user or changing a role takes effect without waiting for the token to expire.
- The role × action matrix lives in [docs/AUTHORIZATION.md](docs/AUTHORIZATION.md).

## API Keys

- Managed keys issued from `/admin/api-keys` are stored in the MySQL `ApiKey` table as SHA-256 hashes (`keyHash`, unique). The plaintext `devlogia_sk_...` secret is returned once at issue time and cannot be recovered; lookups hash the candidate and compare with `crypto.timingSafeEqual`.
- `superadmin` and `admin` may issue and revoke keys; `tenantAdmin` may list them only.
- Environment-provided keys (`API_KEYS`, `DEVPORTAL_SANDBOX_API_KEY`, `FEDERATION_API_KEY`, `DEVLOGIA_SDK_TOKEN`) are unchanged.
- The OpenAPI document registers an `ApiKeyAuth` bearer scheme, but no route verifies managed keys yet, so no operation declares it.

## Rate Limiting & Redis

- Rate limiting and webhook replay protection use Redis (`RATE_LIMIT_REDIS_URL`, falling back to `REDIS_URL`) and fall back to per-instance memory when it is absent.
- `REDIS_REQUIRED=true` marks Redis as mandatory; it defaults to on when `VERCEL_ENV=production`. Non-Vercel production hosts must set it explicitly. When required Redis is missing, the app logs an error and `/api/health` reports `redis: error` (overall `degraded`, with `rateLimit.degraded`).
- The limiter fails open behind a circuit breaker: after any Redis connect or command error it uses per-instance memory and makes no Redis calls for `REDIS_RETRY_COOLDOWN_MS` (default 45 s), so an outage costs at most one connect/command timeout (2 s / 500 ms) per window per instance. `/api/health` exposes `rateLimit.circuitOpen`. Limits are weaker per instance during that window.
- The webhook tester's replay store does not degrade: when Redis is required but unavailable it returns `503`.
- The `x-devlogia-internal` header bypasses rate limiting only when its value matches `INTERNAL_REQUEST_SECRET` (constant-time compare). When the secret is unset the header is ignored. Previously any request carrying `x-devlogia-internal: 1` bypassed the limiter; out-of-repo callers that relied on that must now send the secret.

## Webhook Tester (Developer Portal)

`POST /api/devportal/webhooks/test` sends a signed request to a caller-supplied URL. It is protected because it performs server-side requests and signs payloads:

- Requires a session with role `superadmin`, `admin`, or `tenantAdmin` (`401`/`403` otherwise).
- Only `http:` and `https:` targets are accepted. Hostnames that fail to resolve, and any address in a private, loopback, link-local/cloud-metadata, carrier-grade NAT, benchmarking, multicast, broadcast, NAT64, unique-local, or site-local range (IPv4-mapped IPv6 included) are rejected with `400` (`src/lib/security/outbound-url.ts`).
- The request is sent with `http`/`https.request` and a guarded `lookup` hook that classifies the address actually used for the connection. This closes the DNS-rebinding window between the pre-flight check and the connect; it is not an accepted gap.
- Redirects are never followed, the request times out after 10 s, and each nonce can be used once within `WEBHOOK_REPLAY_TTL_SEC` (`409` on replay).
- The whole developer portal is a beta module and returns 404 in production unless `BETA_MODULES` includes `devportal`.

## Beta Module Gating

`BETA_MODULES` lists the beta platform modules (`workspaces`, `marketplace`, `federation`, `extensions`, `devportal`, or `all`) a deployment exposes. When it is unset, none are exposed in production. The proxy (`src/proxy.ts`) returns 404 for disabled module paths before any auth check, so a disabled module has no reachable API surface. Keep it a plain server env var (never `NEXT_PUBLIC_`). Details: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#beta-platform-modules).

## Threat model (summary)

This is a summary of the main attack surfaces, what defends each one today, and what is still open. It reflects a read of the code paths named below; items marked "not verified" were not confirmed. It is not a penetration test.

| Surface                                      | Threat                                                            | Mitigation (path)                                                                                                                                                                                                                                                                      | Residual risk                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin auth (NextAuth, JWT)                   | Credential stuffing; forged or stolen session token               | bcrypt password check and JWT sessions (`src/lib/auth.ts`); the proxy requires a token for `/admin` and `/api/admin` (`src/proxy.ts`); role and `isActive` are re-read from the database on each token refresh (`src/lib/auth.ts`)                                                     | No login-specific rate limit found in `src/lib/auth.ts` or `src/proxy.ts` (not verified at the platform or WAF level). No MFA in the app. No session `maxAge` is configured, so the NextAuth default applies. A leaked `NEXTAUTH_SECRET`/`AUTH_SECRET` lets an attacker forge sessions; rotate per [`docs/ROTATION.md`](docs/ROTATION.md).                                                                                                                                                                                                              |
| RBAC bypass                                  | A low-privilege role reaching a privileged action                 | Central `can`/`assertCan` in `src/lib/rbac.ts`; admin mutations call it per route                                                                                                                                                                                                      | The proxy only gates `/admin` and `/api/admin`; every other route must check for itself. Per-route coverage was not audited. `src/app/api/uploadthing/route.ts` and `src/app/api/mdx/preview/route.ts` require only a session, not a specific permission. Some routes compare `role` strings directly instead of calling `can`.                                                                                                                                                                                                                         |
| API keys                                     | Database leak exposes keys; key guessing; over-broad keys         | Managed keys stored as SHA-256 hashes with scopes, expiry and revocation; env keys compared with `timingSafeEqual` (`src/lib/security/api-keys.ts`)                                                                                                                                    | Env-provided keys live in plaintext in the environment. `verifyApiKey` has no caller outside `src/lib/security/api-keys.ts`, so managed keys do not gate any route yet (see API Keys above).                                                                                                                                                                                                                                                                                                                                                            |
| Inbound webhooks (Stripe)                    | Forged or tampered billing events                                 | Both `src/app/api/webhooks/stripe/route.ts` and `src/app/api/billing/webhook/route.ts` read the raw body and call `stripe.webhooks.constructEvent` with `STRIPE_WEBHOOK_SECRET` (`parseStripeWebhook` in `src/lib/billing/stripe.ts`). A missing secret throws; failures return `400`. | Two routes expose the same handler. De-duplication of replayed valid events is not verified. Timestamp tolerance is the Stripe SDK default (not configured here).                                                                                                                                                                                                                                                                                                                                                                                       |
| Outbound webhooks and replay protection      | Spoofed deliveries; replay of signed test requests                | The developer-portal tester signs payloads with HMAC-SHA256 (`WEBHOOK_SIGNING_KEY`) and registers each nonce once in Redis (`src/app/api/devportal/webhooks/test/route.ts`, `src/lib/security/replay-store.ts`). SSRF guard in `src/lib/security/outbound-url.ts`.                     | Production deliveries via `triggerOutbound` (`src/lib/webhooks.ts`) carry no signature, no timeout and no URL guard (targets come from `WEBHOOKS_OUTBOUND_URLS`); receivers cannot verify origin. The replay store is a sender-side nonce check, not receiver-side protection. Without Redis it falls back to per-instance memory.                                                                                                                                                                                                                      |
| Federation signatures                        | Forged or replayed federation queries                             | RSA-SHA256 over method, path, timestamp and body, verified against `FEDERATION_SIGNING_PUBLIC_KEY` (`src/lib/security/federation-signature.ts`, used by `src/app/api/federation/query/route.ts`); the route also requires a session with `federation:view`.                            | The verifier never checks timestamp freshness and keeps no nonce, so a captured signed request is replayable indefinitely.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Draft preview (`src/app/api/draft/route.ts`) | Unauthorized access to draft preview                              | The editor's share-link flow first requests a signed, 15-minute, per-post token (`src/app/api/admin/posts/[id]/preview-token/route.ts`, `src/lib/cms/preview-token.ts`).                                                                                                               | `/api/draft` accepts `DRAFT_PREVIEW_SECRET` or, when unset, the hardcoded default `devlogia-draft-secret-token` (`src/app/api/draft/route.ts:9`). The editor embeds the same literal in client code as a fallback link (`src/components/editor/Editor.tsx:271,282`), so the default is public. The `devlogia_draft_preview` cookie the route sets is not read anywhere in `src/`, so the current impact looks limited, but the endpoint is a standing weakness. Set `DRAFT_PREVIEW_SECRET` in production; note the editor fallback then stops matching. |
| MDX rendering and XSS                        | Script or HTML injected through post or page content              | `renderMdx` (`src/lib/mdx.tsx`) uses `next-mdx-remote` 6.0.0, whose `blockJS` option (strip `{...}` expressions) defaults to true and is not overridden.                                                                                                                               | No HTML sanitizer (`rehype-sanitize` or similar) is in the pipeline, and raw JSX/HTML elements in content are not stripped. Whether specific tags such as `<script>` or `<iframe>` execute was not tested. The CSP allows inline scripts (see headers above), so it is not a backstop. Authors (writer and above) are therefore trusted. The editor preview injects rendered HTML with `dangerouslySetInnerHTML` (`src/components/editor/Editor.tsx:507`).                                                                                              |
| AI prompt injection and cost                 | Prompt injection; abuse of paid model calls; PII sent to a model  | Email and phone masking, optional OpenAI moderation, a per-user rate limit of 30 per 30 minutes, an optional monthly USD budget (`src/lib/ai/guardrails.ts`)                                                                                                                           | No prompt-injection defence beyond moderation. Moderation is off by default (`MODERATION_PROVIDER=none`) and fails open if the provider errors. The budget is off unless `AI_COST_BUDGET_MONTH_USD` is set. Masking is regex-based and misses other PII.                                                                                                                                                                                                                                                                                                |
| Uploads                                      | Malicious or oversized files; SSRF through URL import             | MIME allowlist, size cap, random object names, SHA-256 checksum (`src/lib/storage.ts`); session required (`src/app/api/uploadthing/route.ts`)                                                                                                                                          | The allowlist default `image/*` includes SVG, which can carry script when opened directly from the public bucket. The MIME type is the one declared by the client; content sniffing is not verified. Any authenticated role can upload. The JSON URL-import path calls `fetch` on a caller-supplied URL without the guard used by the webhook tester (SSRF).                                                                                                                                                                                            |
| Rate limiting                                | Brute force and abuse of public endpoints                         | Redis token bucket with in-memory fallback and escalating blocks (`src/lib/ratelimit.ts`), applied to `/api/subscribe` and the AI routes                                                                                                                                               | Fails open during Redis outages (see above). The client key is derived from request headers such as `x-forwarded-for` (`resolveRateLimitKey`), so correct proxy configuration matters.                                                                                                                                                                                                                                                                                                                                                                  |
| Public write endpoints                       | Spam and data pollution                                           | None beyond input validation                                                                                                                                                                                                                                                           | `POST /api/posts/[id]/comments` (`src/app/api/posts/[id]/comments/route.ts`) accepts unauthenticated comments, auto-approves them and has no rate limit. `POST /api/telemetry` (`src/app/api/telemetry/route.ts`) accepts arbitrary JSON from anyone and persists it into the `AuditLog` table.                                                                                                                                                                                                                                                         |
| AI audit field encryption (`AIAuditLog`)     | Prompt excerpts readable by anyone with database or backup access | Encryption is implemented in `src/lib/security/audit-encryption.ts` (AES-256-GCM) and wired in `src/lib/prisma.ts` as a Prisma `$use` middleware.                                                                                                                                      | **Currently inactive.** `$use` was removed in Prisma 6 (installed: `@prisma/client` 6.18.0), so `src/lib/prisma.ts` takes its fallback branch, logs "skipping audit encryption middleware", and stores `promptExcerpt` in plaintext. The fix is to move the logic to a `$extends` query extension. See [Audit logging](#audit-logging).                                                                                                                                                                                                                 |

## Runtime & Dependencies

- `package.json` declares `"engines": { "node": "22.x || 24.x" }`, which Vercel uses to pick the runtime. `.nvmrc` (24) is only a convenience for local nvm users.
- CI tests on Node 22 and 24; scheduled workflows run on Node 24. Node 20 is no longer supported.
- `/api/og` runs on the Node.js runtime; no route uses the Edge runtime.

## Supabase Storage Policies

Provision RLS policies for the `devlogia-media` bucket:

```sql
-- Allow public reads
create policy "Public read"
  on storage.objects for select
  using (bucket_id = 'devlogia-media');

-- Allow authenticated writes
create policy "Authenticated write"
  on storage.objects for insert
  with check (
    bucket_id = 'devlogia-media'
    and auth.role() = 'authenticated'
  );

-- Allow authenticated deletes only for service role
create policy "Service delete"
  on storage.objects for delete
  using (
    bucket_id = 'devlogia-media'
    and auth.role() = 'service_role'
  );
```

The upload utility (`src/lib/storage.ts`) enforces:

- SHA-256 checksums for all uploads
- MIME allowlist (`SUPABASE_ALLOWED_MIME_TYPES`) and max size (`SUPABASE_MAX_FILE_SIZE_MB`)
- Local stub storage when Supabase is not fully configured. A configured Supabase upload error is surfaced; it does not silently fall back to local disk.

## Data Privacy

What the application stores about people, from `prisma/schema.prisma` and the routes named below.

| Data                                                                                   | Where                                                                                   | Notes                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff accounts: email, bcrypt `passwordHash`, `isActive`, `createdAt`                  | MySQL, `User` model (`prisma/schema.prisma:110`)                                        | There is no name column. Public visitors do not have accounts.                                                                                                                                                                                                                      |
| Commenter name, email and comment text                                                 | MySQL, `Comment` model (`prisma/schema.prisma:817`)                                     | Written by the unauthenticated endpoint `src/app/api/posts/[id]/comments/route.ts`. The email is stored but not returned by the public GET.                                                                                                                                         |
| Newsletter subscriber email                                                            | Forwarded to Buttondown or Resend (`src/app/api/subscribe/route.ts`)                    | There is no subscriber table in the database and the route does not import Prisma, so the address is not stored locally. Retention and deletion are handled in the provider's dashboard.                                                                                            |
| Per-staff-user reading and personalization profile (topics, view and session counts)   | MySQL, `UserProfile` and related models (`prisma/schema.prisma:382`)                    | Opt-out flags `personalizationOptOut` and `analyticsOptOut`; opting out clears affinities and the Redis feed cache (`src/lib/personalization/privacy.ts`). The opt-out and export routes are limited to `superadmin` (`src/app/api/admin/privacy/route.ts`, `.../export/route.ts`). |
| AI usage records: user, post, task, model, tokens, cost                                | MySQL, `AIUsage` (`prisma/schema.prisma:306`)                                           | Written by `recordAIUsage` in `src/lib/ai/guardrails.ts`.                                                                                                                                                                                                                           |
| AI audit records: prompt SHA-256, first 200 characters of the prompt (`promptExcerpt`) | MySQL, `AIAuditLog` (`prisma/schema.prisma:324`)                                        | Callers mask emails and phone numbers first (`maskSensitiveContent`; confirmed in `src/app/api/ai/writer/route.ts`, other callers not verified). **The excerpt is intended to be encrypted but currently is not; see [Audit logging](#audit-logging).**                             |
| Audit trail events: actor id, action, target id, JSON `meta`                           | MySQL, `AuditLog` (`prisma/schema.prisma:270`)                                          | `user:delete` stores the deleted user's email in `meta`. `POST /api/telemetry` also writes client-supplied JSON here.                                                                                                                                                               |
| Uploaded media                                                                         | Supabase Storage bucket `devlogia-media`, with metadata in MySQL (`src/lib/storage.ts`) | Public-read bucket; see Supabase Storage Policies.                                                                                                                                                                                                                                  |
| Application logs                                                                       | Logtail and Sentry when configured                                                      | `POST /api/telemetry` logs the full client payload (`src/app/api/telemetry/route.ts`).                                                                                                                                                                                              |

Billing, tenant and marketplace tables (`Order`, `Payout`, `BillingAccount`, and others) exist in the schema but were not reviewed for personal data.

**Retention.** There is no automated retention or purge policy in code for any of the tables above; rows stay until someone deletes them. The only retention figures in the repository are for backups: managed MySQL snapshots with point-in-time recovery for at least 14 days, and Supabase Storage bucket exports for 7 days (`docs/BACKUP_RESTORE.md`). Deleted data therefore remains in backups for at least that long, and operators must enforce retention on backup copies themselves.

**Deletion and export.**

- Staff users: `DELETE /api/admin/users/[id]` (`src/app/api/admin/users/[id]/route.ts`) hard-deletes the user and role rows and records a `user:delete` audit event. It does not purge the user's `AuditLog`, `AIUsage` or `AIAuditLog` rows or their posts. Whether the database foreign keys allow deleting a user who has such rows was not tested. `UserProfile` cascades. Deactivating (`isActive=false`) is the reversible alternative.
- Comments: staff can delete them (`src/app/api/admin/comments/[id]/route.ts`); commenters have no self-service route. Comments are also deleted when their post is.
- Newsletter subscribers: no unsubscribe or deletion endpoint exists in this repository.
- No data-subject request workflow, account self-deletion route or per-person export exists. Related exports are `GET /api/admin/export` (content, including comments; `admin`/`superadmin`) and `GET /api/admin/privacy/export` (the caller's own personalization insights; `superadmin`).

## Audit Logging

**What is recorded.** `recordAuditLog` (`src/lib/audit.ts`) writes to the `AuditLog` table with fields `userId`, `action`, `targetId`, `meta` (JSON) and `createdAt` (`prisma/schema.prisma:270`). Write failures are caught and logged to the console, so an audit write that fails does not fail the request. Writers include:

- Post and page create, update, publish, unpublish, delete, bulk actions, review states and revision restores (`src/app/api/admin/posts/**`, `src/app/api/admin/pages/**`, `src/lib/cms/revisions.ts`, `src/lib/cms/scheduled-publishing.ts`).
- User create, update, role change and delete (`src/app/api/admin/users/**`).
- Media update and delete, and comment status change and delete (`src/app/api/admin/media/[id]/route.ts`, `src/app/api/admin/comments/**`).
- Billing events `billing.order.recorded`, `billing.order.refunded` and `billing.payout.settled` (`src/lib/billing/stripe.ts`).
- Unauthenticated telemetry events as `telemetry:<event>` (`src/app/api/telemetry/route.ts`).

Not recorded: sign-ins and failed sign-ins, API key issue or revoke (not verified), and read access.

**AI audit trail.** A separate `AIAuditLog` table (`prisma/schema.prisma:324`) records each AI request through `recordAuditLog` in `src/lib/ai/guardrails.ts`: user, post, task, model, provider, token count, whether moderation blocked it, a SHA-256 hash of the prompt and a 200-character prompt excerpt. It is distinct from `src/lib/audit.ts`, which shares the function name.

**Who can view it.** `/admin/audit` (`src/app/admin/(console)/audit/page.tsx`) requires a session and `can(user, "user:list")`, which is true for `superadmin` and `tenantAdmin` and false for `admin` and below (`src/lib/rbac.ts`). It shows the latest 100 events of 13 content and user actions (actor email, action, target, time); `meta`, billing events, `user:delete` and telemetry rows are not shown there. There is no UI for `AIAuditLog`. Direct database access shows everything.

**AI audit field encryption: implemented but inactive.** `src/lib/security/audit-encryption.ts` encrypts a string with AES-256-GCM and a random 12-byte IV into `v1:<iv>:<ciphertext>:<tag>` (base64), using `AUDIT_ENCRYPTION_KEY`, a base64-encoded 32-byte key that throws if missing or the wrong length. `src/lib/prisma.ts` is meant to apply it to `AIAuditLog.promptExcerpt` on create, update and createMany via the Prisma `$use` middleware. On the installed `@prisma/client` 6.18.0, `$use` does not exist (it was removed in Prisma 6), so `src/lib/prisma.ts` logs "skipping audit encryption middleware" and never encrypts. As things stand:

- `promptExcerpt` is stored in plaintext.
- `AUDIT_ENCRYPTION_KEY` is not read at runtime, so it is not currently required.
- Nothing in `src/` calls `decryptAuditField` apart from its unit test (`src/lib/__tests__/audit-encryption.test.ts`), so there is no in-app way to read encrypted excerpts.

Known gap, no code change made here: re-implement the encryption as a `$extends` query extension. Before enabling it, note that the column is `VARCHAR(200)` (`prisma/migrations/20260710001000_add_ai_recommendation_tables/migration.sql`) while a 200-character excerpt encrypts to roughly 310 characters, so the column would also need widening. Once encryption is active, `AUDIT_ENCRYPTION_KEY` becomes required whenever an AI audit row is written, and the key must be treated as in [`docs/ROTATION.md`](docs/ROTATION.md#audit-encryption-key).

**Tamper-protection limits.** The audit tables are ordinary mutable MySQL tables. There is no hash chaining, signing, append-only constraint or external log shipping for them in code, and anyone with database write access can alter or delete rows. Audit writes are best effort (see above). `AuditLog` also accepts anonymous data through `/api/telemetry`, which weakens its value as a trusted record. No retention policy applies to either table. Use database permissions, backups and the log drains (Logtail, Sentry) for stronger guarantees.

## Secret Rotation

See [`docs/ROTATION.md`](docs/ROTATION.md) for detailed steps. Key highlights:

| Secret                 | Rotation  | Notes                                                                            |
| ---------------------- | --------- | -------------------------------------------------------------------------------- |
| `SUPABASE_SECRET_KEY`  | Quarterly | Requires Supabase dashboard update + redeploy                                    |
| `LOGTAIL_TOKEN`        | On leak   | Update on Vercel + GitHub Actions                                                |
| `NEXTAUTH_SECRET`      | Annual    | Rotate after invalidating sessions                                               |
| `SENTRY_DSN`           | On leak   | Trigger a controlled test event from the deployed app and verify it in Sentry    |
| `DRAFT_PREVIEW_SECRET` | On leak   | Unset falls back to a public default; see Threat model and `docs/ROTATION.md`    |
| `AUDIT_ENCRYPTION_KEY` | On leak   | Field encryption is currently inactive; see Audit Logging and `docs/ROTATION.md` |

## Credential Hygiene

- Avoid committing `.env` files. CI pulls secrets from GitHub Action secrets.
- Require MFA for all providers (Vercel, Supabase, AWS).
- Grant minimum IAM privileges to CI service accounts.

## Monitoring & Alerts

- `/api/health` includes database, storage, Redis, and rate limit diagnostics.
- `/api/ready` fails when `MAINTENANCE_MODE=true` or when migrations are pending.
- Configure alerting thresholds from [`docs/ALERTS.md`](docs/ALERTS.md) in your observability platform.

## Incident Response

1. Enable maintenance mode (`MAINTENANCE_MODE=true`).
2. Capture logs via Logtail search and Sentry timeline.
3. Evaluate the rollback plan in [`docs/ROLLOUT.md`](docs/ROLLOUT.md) if customer impact persists > 5 minutes.
4. After mitigation, publish RCA and rotate impacted keys.
