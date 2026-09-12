# finpanel

## What it is

A self-hosted household finance control panel. It automates the monthly ritual of pulling
bank transactions, categorizing them, working out what's available to save or invest,
tracking trades and net worth, and keeping utility costs in one place — for one household,
running entirely on infrastructure you control.

Backend: FastAPI + PostgreSQL 16. Frontend: React + TypeScript SPA served by nginx. The
whole stack — database, API, background worker and web — runs from one `docker compose up`.

## Quick start

```bash
cp .env.example .env   # set the Postgres password, then:
docker compose up -d
```

Open `http://localhost:8080` and complete the first-run setup wizard. Creating the login
needs a **setup token**, so nobody else can claim a fresh instance: the api generates one on
first start and prints it in its log —

```bash
docker compose logs api | grep -A2 "setup token"
```

— and the wizard asks for it on the first step. It is also stored in the api container at
`/data/bootstrap-token`. To choose the token yourself, set `FINPANEL_BOOTSTRAP_TOKEN` in
`.env` before the first start.

The web port listens on `127.0.0.1` only, so a reverse proxy on the same host is the intended
way to reach finpanel (see below). Set `FINPANEL_HTTP_BIND=0.0.0.0` in `.env` only if your
TLS proxy runs on another machine, and never expose plain HTTP beyond that proxy.

`FINPANEL_ENV` must stay `production` (the default) for any deployment reachable over the
network; it relaxes only the HTTPS requirement, and only for local/dev use.

## Reverse proxy and TLS

finpanel doesn't terminate TLS itself — put a reverse proxy in front and point
`FINPANEL_PUBLIC_URL` at its public `https://` address. With [Caddy](https://caddyserver.com),
that's:

```
finpanel.example.com {
    reverse_proxy localhost:8080
}
```

Caddy obtains and renews the certificate automatically. Any proxy that forwards
`X-Forwarded-For` works equally well.

Tell finpanel which address the proxy connects from, so that per-IP rate limits, the
sessions list and the audit log see real client addresses rather than the proxy's. From
inside the `web` container a proxy on the Docker host appears as the bridge gateway, usually
`172.17.0.1`; a proxy in another container appears with its network address:

```
FINPANEL_TRUSTED_PROXIES=172.17.0.1/32
```

With the default (`127.0.0.1/32`, i.e. no proxy trusted) every request behind a proxy counts
against one shared login rate-limit bucket, which is safe but means one client can slow down
sign-in for everyone.

## Backups and the master key

```bash
make backup                    # writes backups/finpanel-<timestamp>.sql.enc
make restore FILE=backups/finpanel-20260101-120000.sql.enc
```

finpanel encrypts every secret it stores (bank private key, provider API keys, two-factor
secrets and recovery codes) with an **encryption key**, also called the master key. On first
start it generates one and keeps it in `/data/master.key` on the `key-data` volume — separate
from the database volume, so a copy of the database alone reveals nothing. The setup wizard
shows the key once and asks you to save it, for example in a password manager; it is shown
only during setup and for at most 24 hours after the login was created, and every display is
recorded in the audit log. If you would rather manage it yourself, set `FINPANEL_MASTER_KEY` (or `FINPANEL_MASTER_KEY_FILE`) before
the first start; it then takes precedence and is never displayed.

A backup is a `pg_dump` encrypted with `openssl enc` (AES-256-CBC, PBKDF2) using a password
derived from that key, plus a `.hmac` sidecar that `make restore` verifies before any SQL
reaches the database — keep the two files together.
Losing the key keeps your transactions, categories and settings, but every stored secret
(two-factor secrets and recovery codes, the bank private key, provider API keys) becomes
permanently unreadable, and existing backups can no longer be decrypted. Keep the key backed
up somewhere other than the database backups themselves. If you still
have the server, `docker compose exec api cat /data/master.key` prints a generated key.

## Starting over with a new login

The login is meant to be the only one on the instance, so there is no "create account" on
the sign-in page: anyone who could reach it could otherwise claim your data. To replace the
login without losing anything else, run this on the host:

```bash
docker compose exec api python -m finpanel.cli reset-account
```

It deletes the user (and its two-factor setup) and keeps the household, settings and
categories, prints a fresh setup token, and asks you to restart the api. Open `/setup`
afterwards to create the new login with that token. The reset is recorded in the audit log.

## Development

```bash
make dev                        # docker compose stack with hot reload for api + worker + db
cd frontend && pnpm dev         # Vite dev server, proxies /api to the compose api on :8000
make test                       # backend (pytest) + frontend (vitest)
```

See `CLAUDE.md` for architecture rules and conventions.

## Roadmap

finpanel is built as six sub-projects, each with its own spec and plan under
`docs/superpowers/`:

1. **Foundation** — scaffold, compose, auth, encrypted settings, wizard, admin shell, CI, security baseline.
2. **Accounts & bank sync** — Enable Banking consents, sessions, accounts, balances, transactions, manual accounts.
3. **Expenses triage** — categories, rule engine, triage UI, income/internal-transfer classification, recurring flag, charts, history import.
4. **Monthly cycle & transfers** — cycle state machine, recurring-bill detection, available balance, allocation buckets, transfer checklist, month-close snapshots.
5. **Investments & pricing** — trade ledger, price providers, FX, valuation, variation, holdings import.
6. **Net worth dashboard & utilities** — manual assets/liabilities, home dashboard, utilities module, balances import.

## Security

This application handles bank data and is held to a high security bar. Every PR is checked
against [`REVIEW.md`](REVIEW.md) before merge. If you find a security issue, please report
it privately through GitHub's vulnerability reporting rather than a public issue; see
[`SECURITY.md`](SECURITY.md).

## Trademarks

Enable Banking, Alpha Vantage and CoinGecko are trademarks of their respective owners. Their
logos appear in the integrations screens only to identify the services being configured; this
project is not affiliated with or endorsed by them. Sources are listed in
`frontend/src/features/settings/providerLogos.ts`.

## License

MIT — see [`LICENSE`](LICENSE).
