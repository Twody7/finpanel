# finpanel — agent guide

Self-hosted household finance control panel. Backend: FastAPI (`backend/src/finpanel`), managed with `uv`. Frontend: React + TypeScript + Vite (`frontend/`), managed with `pnpm` 9. PostgreSQL 16. Docker Compose ties `db`, `api`, `worker` and `web` together. Specs and plans live in `docs/superpowers/`, which is git-ignored: it stays on the developer's machine and is not published.

## Commands
- `make test` — all backend (pytest, needs Docker for testcontainers) and frontend (vitest) tests. Run before claiming anything works.
- `make lint`, `make typecheck` — ruff check/format and mypy strict on the backend; eslint, prettier and tsc on the frontend.
- `make gen-client` — regenerate `frontend/openapi.json` and `frontend/src/shared/api/schema.d.ts` from the backend's OpenAPI schema after changing any route or schema. CI's `contract` job fails if either file is stale.
- `make dev` — `docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build` (hot-reloading API + worker + db); run `pnpm dev` in `frontend/` alongside it for the SPA (Vite proxies `/api` to `:8000`).
- `make backup` / `make restore FILE=backups/<name>.sql.enc [REPLACE=1]` — shortcuts for `docker compose run --rm --build backup` / `restore [--replace] <file>`: one-shot services (profile `tools`) built from `deploy/backup/`, so a host needs only Docker. The file format is frozen (old backups must restore, new ones must restore with the old host scripts); `make test-backup` (`scripts/tests/backup-roundtrip.sh`, CI's `backup` job) proves both directions against `scripts/tests/legacy/`.
- `cd backend && uv run alembic revision --autogenerate -m "<msg>"` — after model changes; review the generated file by hand. One migration per PR.

## Architecture rules
- `core/` holds cross-cutting primitives only (config, db, security, crypto, logging, errors, the settings/job registries, audit). Each domain lives in `modules/<name>/` with `models.py`, `schemas.py`, `service.py`, `router.py`, `tests/`. Current modules: `auth`, `household`, `settings`, `categories`, `jobs`, `banking`, `expenses`, `plan`, `backup`.
- Never import another module's `models`; call its `service` functions instead.
- `modules/banking/` owns connections, accounts, balances and transactions. `provider.py` is the port and `enablebanking.py` the only file that knows the provider's field names, URLs and units — `maximum_consent_validity` is in SECONDS and is converted to days there. Tests drive `FakeBankProvider` through the `get_provider` dependency override; nothing in the suite reaches the network.
- `modules/banking/transaction_service.py` is banking's generic query/write surface for transactions (lists, outcome writes with undo snapshots, aggregates). `modules/expenses/` owns what triage means — normalisation, rules, transfer pairing, summaries, the spreadsheet import — and reaches `bank_transaction` only through it.
- `modules/plan/` owns account roles, monthly plans, the transfer checklist and month closes. A plan is computed live (`service._live`) until Confirm and frozen in `monthly_plan.frozen` after. Its status is derived, never stored, and a month is closed exactly when a `month_close` row exists. Checklist matching (`matching.py`) runs as the `plan.checklist` sync hook (registered after the expenses hooks), after Confirm, and on every read. It sorts an entry only when it is unsorted (`triage_source = "plan"`).
- `modules/backup/` owns automatic backups: the `backup.run` job and the `backup.schedule|time|keep` settings. `fileformat.py` is byte-compatible with `deploy/backup/` and frozen; `make test-backup` proves both restores read worker backups. Only the worker mounts `/backups` (read-write), and `prune` only ever deletes `finpanel-auto-*` files. A job whose timing is a setting sets `JobDescriptor.schedule`; the worker leaves it out of APScheduler, and `runner.enqueue_due` queues it at each slot. `backend/Dockerfile` pins pg_dump (`PG_CLIENT_VERSION`) to the db image's exact PostgreSQL release: move it with the postgres digest (`make test-backup` fails while they differ).
- `account.in_expenses` (banking) decides whether an account's entries show in Expenses. `transaction_service.shown_in_expenses` is applied in every Expenses-scoped query (lists, view counts, latest unsorted month, category totals, month stats, sorted counts), and the plan's close card, its close snapshot (`month_summary`) and the previous-month check follow it too, through `count_views` / `month_summary`. Balances, sync, dedupe, transfer pairing, rules, rule previews, the import's month counts, deletes and the plan's matching and estimates never look at it. The plan sets it when an account's role *changes* (everyday on, savings and investing off) through `banking.service.set_in_expenses`. A same-role edit or removing the role leaves it, and a person overrides it on the Accounts tab. It is not "In totals" (`include_in_totals`, balances and net worth).
- Deleting an account (`DELETE /accounts/{id}?confirm_name=`, also `DELETE /banking/connections/{id}?delete_accounts=true`) is banking's: it releases the far side of transfers paired with another account (`transaction_service.delete_for_account`), then relies on `ON DELETE CASCADE` for every row hanging off `account.id`. A module that adds such a table cascades it and registers a counter in `account_dependents` (`core/registry.py`) for the confirmation preview; `plan/descriptors.py` registers the plan's. Archiving is `POST /accounts/{id}/archive`. The server re-checks `confirm_name`, so a stale page's bare DELETE is a 422.
- Bank sync calls the hooks registered in `sync_hooks` (`core/registry.py`) after storing each account's rows, each in its own savepoint; a failing hook never fails the sync. Hooks get only rows the run created or whose status, amount, currency or effective date changed — never rows merely re-read from the overlap, or the next sync would undo an Unpair or Clear. `expenses/descriptors.py` registers transfer pairing then rules. The worker registers them in `register_registries()`; a subprocess test guards it.
- Rules never overwrite a manual choice or a transfer pairing; pending entries are never sorted (they are reissued under new keys and swept).
- Transactions carry a non-null `effective_date` (booking, else value, else transaction date, else the run date). Sort, filter and dedupe on it: pending entries routinely have no booking date.
- Expenses group entries by their **counts-in month**: `transaction_service.REPORTING_MONTH`, i.e. `coalesce(counts_in_month, month of effective_date)` — written with the `::timestamp` cast and a literal `'month'` so it matches `bank_transaction_reporting_month_ix`. A person sets it per entry (`counts_in_source = "manual"`); a rule's `months_earlier` / `next_month_from_day` sets it on the rows that rule sorted (`"rule"`, refreshed by `expenses.rules.refresh_rule_months`). A manual month always wins, a manual re-sort drops a rule month, deleting a rule keeps its months as manual. Balances, sync, dedupe, imports and transfer pairing keep using `effective_date`.
- The sync's pending sweep keys on `last_seen_at`, not on dates alone. Booked rows are never deleted by a sync.
- Register new settings in a module's `descriptors.py` via `settings_registry` (`core/registry.py`); register new scheduled jobs via `job_registry`; register new frontend pages in `frontend/src/app/navigation.ts` and in `PAGES` in `modules/settings/descriptors.py`.
- Every mutating endpoint depends on `require_csrf`. Every endpoint except `/health`, `/ready`, `/setup/status`, `/setup/bootstrap`, `/auth/login`, `/auth/totp` and `/banking/callback` depends on `current_user` (see `core/deps.py`). `/banking/callback` is public because the bank's cross-site redirect carries no `SameSite=Strict` cookie; it is authenticated instead by a single-use hashed state token and has its own rate-limit rule.
- `main.py` mounts every module router under a single `/api/v1` prefix on one app (no `root_path` split); `create_app()` strips that prefix back out of the generated OpenAPI document and records it as `servers: [{url: "/api/v1"}]` instead, so the document — and the client generated from it — describe paths relative to the API root the frontend already configures as its base URL. Don't "fix" the missing prefix in `openapi.json`; it's intentional.
- Household fields (`name`, `base_currency`, `locale`, `number_format`) are served by their own `GET`/`PATCH /household` endpoints, not mirrored as `household.*` settings keys. One source of truth, no duplication.
- The scheduler has no persistent job store: APScheduler runs in-memory and jobs are re-registered from code (`worker/maintenance.py`, `job_registry`) on every worker start. "Run now" inserts a `job_run` row with `status="queued"`, and `worker/runner.py`'s `poll_queued()` polls for queued rows every 10s and executes them; the same backend image runs as `api` and (via `command: ["worker"]`) as `worker`.
- Money is `Numeric(18,4)` + `currency`; never `float`.
- IDs are UUID v7; tables use `UUIDPrimaryKeyMixin` + `TimestampMixin`.
- Errors: raise `finpanel.core.errors.*`; never return raw exceptions.

## Frontend design system (Brand Kit v2)
- Colours, radii, shadows and motion come only from `frontend/src/styles/tokens.css` (the brand kit's semantic light/dark values as RGB channels) through the names in `tailwind.config.ts` (`bg-background`, `bg-surface`, `text-text-muted`, `border-border`, `bg-primary`, `text-success`...). No raw hex, no Tailwind palette colours; `src/styles/tokens.test.ts` fails on them and on legacy tokens. `text-success`/`text-warning` deliberately map to AA-tuned steps, and light mode's focus ring is primary - both explained in `tokens.css`.
- Build screens from `src/shared/ui` (Button/IconButton, Input/Select/Textarea via `field.tsx`, Card/SectionHeader, PageHeader + `PAGE`, Stat, Badge, Alert, EmptyState, Table, Tabs, Dialog...). Cards are border-led (`CARD`), never nested; one primary button per context; green is never a button.
- Focus styling is global (`:focus-visible` in `index.css`); don't add per-element rings or `outline-none`.
- Logos/favicons are the kit's files (`src/assets/brand/`, `public/`), rendered via `shared/ui/Logo`. Never redraw them.
- Transaction amounts are always signed; money in may be `text-success`, money out stays `text-text`.
- Any change to what a user sees or does in the frontend must follow `.claude/skills/ui-change/SKILL.md`: UX review first, then layout, feedback and copy rules learned from the UI/UX review, and verification in a real browser at phone to 2560px widths (jsdom proves no layout).

## Security rules (non-negotiable)
- Secrets go through `SettingsService` with `is_secret=True`. Never log, return, or put them in OpenAPI examples.
- Never log request bodies from auth or banking endpoints. Use `extra=` fields; the redaction filter runs on all logs.
- Cookies: `HttpOnly; Secure; SameSite=Strict`. Do not add token-in-localStorage auth.
- Any change under `modules/auth`, `modules/settings`, `core/security.py`, `core/crypto.py`, `core/deps.py`, `deploy/nginx/` must follow `.claude/skills/security-review/SKILL.md`.

## Testing conventions
- TDD: failing test first. Backend API tests use the `logged_in` fixture and a real Postgres (via testcontainers). Frontend tests mock the API with MSW handlers in `src/test/server.ts`.
- Frontend money arithmetic goes through `shared/decimal.ts` (BigInt minor units); `ratio()` is the only float and is for geometry.
- Security behaviours have explicit tests (cookie flags, CSRF, lockout, redaction, encryption at rest). Keep them green.

## Common mistakes
- Forgetting `await db.commit()` in a router after a service call.
- Adding a table without adding it to the truncate list in the `household` fixture in `backend/tests/conftest.py` — a test using a new table will bleed state into the next test until that table is added there.
- Regenerating the OpenAPI client (`make gen-client`) and forgetting to commit both `frontend/openapi.json` and `frontend/src/shared/api/schema.d.ts`.
- Looping a TanStack mutation with `mutate(x, { onSuccess })`: only the latest call's callback fires. Use `mutateAsync` per item.
- Showing a spinner only for the HTTP call when the endpoint just enqueues a job: keep it until the job run finishes.
- Treating green vitest runs as proof a layout works: jsdom has no geometry. Look in a browser.
- Renaming UI text without updating `frontend/e2e/`: `make test` skips Playwright, CI's `e2e` job does not. Run `./scripts/e2e.sh`.

## Commit convention
Plain conventional commits (`type(scope): summary`). No trailers, no co-author lines, no mention of AI assistance — in commit messages or PR descriptions.
