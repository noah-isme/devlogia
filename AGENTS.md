# Repository Guidelines

## Project Structure & Module Organization
- `src/` hosts the Next.js app router (`app/`), UI components, shared libraries, and types.
- `prisma/` contains the database schema and seed script.
- `tests/e2e/` holds Playwright specs; unit tests live in `src/**/__tests__/` and `tests/`.
- `packages/sdk/` ships the SDK build artifacts (`packages/sdk/dist`).
- `public/` stores static assets, while `openapi.yaml` is the generated API schema.

## Build, Test, and Development Commands
- `pnpm dev` runs the Next.js dev server.
- `pnpm build` / `pnpm start` build and serve the production bundle.
- `pnpm lint` and `pnpm typecheck` run ESLint and TypeScript checks.
- `pnpm test` / `pnpm test:watch` run the Vitest suite (watch for local dev).
- `pnpm test:e2e` runs Playwright (requires a running app); `pnpm test:e2e:full` runs the full Docker + seed + Playwright flow.
- Default local flow (SQLite, no Docker): set `DATABASE_URL="file:./dev.db"` in `.env`, then `pnpm db:local` (generate the SQLite schema/client, reset and seed `prisma/sqlite/dev.db`), `pnpm dev:local`, `pnpm test:local`, `pnpm test:e2e:local`. Prisma blocks the forced reset in `pnpm db:local` when an AI agent runs it, so a human must run that command.
- `pnpm install` and `pnpm test` regenerate the MySQL Prisma client; rerun `pnpm db:local` (or `node scripts/database/local-db.mjs generate`) before `pnpm dev:local`, and use `pnpm prisma:generate:mysql` to switch back explicitly.
- Optional Dockerized MySQL path: `pnpm db:up` / `pnpm db:down` manage the MySQL 8 stack; `pnpm db:reset` resets and seeds.
- `pnpm openapi:generate` regenerates `openapi.yaml` after API changes.

## Coding Style & Naming Conventions
- TypeScript/TSX code is formatted by Prettier (`pnpm format`, `pnpm format:write`).
- ESLint is enforced via `eslint.config.mjs`; keep lint clean before opening a PR.
- Follow Next.js app router conventions under `src/app/` (route groups like `(public)`/`(admin)`).
- Tests use `.test.ts`/`.spec.ts` naming and live under `__tests__` or `tests/`.

## Testing Guidelines
- Unit tests run with Vitest + Testing Library and live alongside code in `src/**/__tests__/`.
- E2E tests live in `tests/e2e/*.spec.ts` and use Playwright.
- Use `.env.test` when running automated suites locally (`cp .env.test .env`), or the SQLite flow (`pnpm test:local`, `pnpm test:e2e:local`).
- CI runs against MySQL 8 and is the authoritative gate; SQLite does not enforce enums, compares text case-sensitively, and never executes the migration files.

## Commit & Pull Request Guidelines
- Prefer the existing feature branch naming patterns (e.g., `feature/ux-polish`).
- Keep commits focused; reference user stories or issues in the commit body when relevant.
- Before PRs, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`.
- If API routes or schemas change, regenerate and commit `openapi.yaml`.
- For major UI updates, include a screenshot in the PR description.

## Security & Configuration Tips
- Start from `.env.example` for local development; keep secrets out of commits.
- Use seeded admin credentials for local testing (see `README.md` for defaults).
