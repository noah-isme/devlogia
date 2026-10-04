# 🔐 Security Hardening Guide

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

## Secret Rotation

See [`docs/ROTATION.md`](docs/ROTATION.md) for detailed steps. Key highlights:

| Secret                      | Rotation  | Notes                                                                         |
| --------------------------- | --------- | ----------------------------------------------------------------------------- |
| `SUPABASE_SECRET_KEY`       | Quarterly | Requires Supabase dashboard update + redeploy                                 |
| `LOGTAIL_TOKEN`             | On leak   | Update on Vercel + GitHub Actions                                             |
| `NEXTAUTH_SECRET`           | Annual    | Rotate after invalidating sessions                                            |
| `SENTRY_DSN`                | On leak   | Trigger a controlled test event from the deployed app and verify it in Sentry |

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
