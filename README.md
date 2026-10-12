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

## Enable Banking setup

finpanel connects to banks through [Enable Banking](https://enablebanking.com), a PSD2
open-banking aggregator. **Every self-hoster registers their own Enable Banking
application** — finpanel ships none, so there is nothing to share between instances and
nothing to leak if one is compromised.

Admin → Integrations walks through it:

1. Click **Generate key pair** and copy the public certificate it shows.
2. In [Enable Banking's control panel](https://enablebanking.com/cp/applications), add a
   new application and choose "Generate outside the browser and import public
   certificate", then paste that certificate in.
3. Paste the callback URL the Integrations card shows into "Allowed redirect URLs".
4. Copy the application ID Enable Banking assigns and paste it back into finpanel's
   Application ID field.

finpanel signs every request to Enable Banking with an RS256 JWT whose `kid` is that
application id; the private key never leaves the server and is encrypted at rest with the
master key (see below).

**The callback URL is built from `FINPANEL_PUBLIC_URL`, never guessed from the browser.**
For a local instance that's `http://localhost:8080/api/v1/banking/callback`; behind a
reverse proxy it's whatever `https://` address `FINPANEL_PUBLIC_URL` is set to. Get this
wrong — say, leave it at `http://localhost:8080` while actually running behind a proxy —
and Enable Banking rejects every sign-in with a redirect mismatch, an error that gives no
hint what's wrong. The Integrations card always shows the exact string the server will
send; register that value, verbatim, and nothing else.

**Read this before spending a weekend on it: sandbox and production see different banks,
and an application can't move between them.** A sandbox application sees mostly German and
Nordic banks plus mock institutions — under Portugal, that's `BBVA` and `Mock ASPSP`,
nothing else. The real Portuguese banks (Caixa Geral, Millennium BCP, Santander Totta,
Novo Banco, BPI, Montepio) reach open banking through SIBS and are visible only to a
**production** application, which Enable Banking grants after contractual formalities are
cleared, or via a whitelisted account. There is no upgrade path: going to production means
registering a second application from scratch. Anyone who skips this and builds their whole
setup against the sandbox will discover, only at the end, that their own bank was never
reachable.

Consents are requested at each bank's maximum validity — Enable Banking reports that figure
in seconds, and finpanel converts it to days — and must be renewed by signing in at the
bank again once they lapse; finpanel has no way to renew one silently. It warns 14 days
ahead of expiry, on the Accounts tab and on Home.

## Backups and the master key

Backup and restore run in a small container beside the database, so the host needs only
Docker (Docker Desktop on macOS and Windows; Compose 2.23 or later) and this folder: no bash,
make or openssl. Run them from the finpanel folder in any terminal, PowerShell included:

```bash
docker compose run --rm --build backup
```

That writes `backups/finpanel-<timestamp>.sql.enc` (the timestamp is UTC) and a `.hmac`
sidecar, readable only by you where the file system has permissions. To restore one, stop the
api and worker, restore, then start everything again:

```bash
docker compose stop api worker
docker compose run --rm --build restore backups/finpanel-20260101-120000.sql.enc
docker compose up -d
```

Restore reads files from the `backups` folder only (`backups\finpanel-….sql.enc` works too).
It refuses a database that already holds data: add `--replace`
(`… restore --replace backups/finpanel-….sql.enc`) to swap the current contents for the
backup's in a single transaction, so that on any error nothing changes. `--build` keeps the
backup image in step with your checkout and takes a second once built. `make backup` and
`make restore FILE=backups/<file>.sql.enc` (plus `REPLACE=1`) are shortcuts for the same
commands.

finpanel encrypts every secret it stores (bank private key, provider API keys, two-factor
secrets and recovery codes) with an **encryption key**, also called the master key. On first
start it generates one and keeps it in `/data/master.key` on the `key-data` volume — separate
from the database volume, so a copy of the database alone reveals nothing. The setup wizard
shows the key once and asks you to save it, for example in a password manager; it is shown
only during setup and for at most 24 hours after the login was created, and every display is
recorded in the audit log. If you would rather manage it yourself, set `FINPANEL_MASTER_KEY` (or `FINPANEL_MASTER_KEY_FILE`) before
the first start; it then takes precedence and is never displayed.

A backup is a `pg_dump` encrypted with `openssl enc` (AES-256-CBC, PBKDF2) using a password
derived from that key, plus a `.hmac` sidecar that restore verifies before any SQL reaches the
database — keep the two files together. Backup and restore use `FINPANEL_MASTER_KEY` from
`.env` when it is set, else the generated key on the `key-data` volume; they don't read
`FINPANEL_MASTER_KEY_FILE`, so if you use that, also set the same key as `FINPANEL_MASTER_KEY`.
To restore on a new machine, put your saved key in `.env` as `FINPANEL_MASTER_KEY` and keep
the old machine's `POSTGRES_USER` (the backup assigns its tables to that user) before the
first `docker compose up`, then follow the restore steps above with `--replace`.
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
