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
mkdir -p backups       # before the first start: on Linux, Docker would create it as root
docker compose up -d
```

Open `http://localhost:8080` (or your proxy's `https://` address, see "Reverse proxy and
TLS") and complete the first-run setup wizard. Creating the login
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
network; `development` relaxes only the HTTPS requirement, and only for local/dev use.

Set `FINPANEL_PUBLIC_URL` to the `https://` address you open finpanel at (see "Reverse proxy
and TLS"); Enable Banking's callback URL is built from it. A plain `http://localhost:8080`
needs `FINPANEL_ENV=development` and works only with a Sandbox Enable Banking application.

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

Enable Banking needs this too: a Production application only accepts an `https://` callback
URL.

Tell finpanel which address the proxy connects from, so that per-IP rate limits, the
sessions list and the audit log see real client addresses rather than the proxy's. For a
proxy running on the Docker host, that's the gateway of finpanel's Compose network, and it
depends on your Docker setup. Find it with:

```
docker network inspect <compose-project>_default --format '{{(index .IPAM.Config 0).Gateway}}'
```

By default the Compose project is named after the directory finpanel runs from, so a
checkout in `finpanel/` uses `finpanel_default`. Then set that gateway in `.env`:

```
FINPANEL_TRUSTED_PROXIES=<that gateway>/32
```

A proxy in another container connects from its own address on the network instead.

With the default (`127.0.0.1/32`, i.e. no proxy trusted) every request behind a proxy counts
against one shared login rate-limit bucket, which is safe but means one client can slow down
sign-in for everyone.

### On a single computer

To use a Production Enable Banking application on the computer finpanel runs on, give
finpanel a local `https://` address with Caddy's own certificate authority. Nothing is
exposed to the network. Save this as `Caddyfile` and run `caddy run` in the same folder
(`caddy start` runs it in the background):

```
{
	default_bind 127.0.0.1 [::1]
	auto_https disable_redirects
}

https://finpanel.localhost:8443 {
	tls internal
	reverse_proxy 127.0.0.1:8080
}
```

`default_bind` keeps Caddy on loopback, and `disable_redirects` stops it from opening an
http-to-https redirect listener on port 80. The port is 8443 rather than 443 because macOS
lets an ordinary user listen below port 1024 only on all interfaces, so it refuses a
loopback-only listener on 443. Port 8443 needs no admin rights anywhere.

While Caddy is running (in another terminal if you started it with `caddy run`), run
`caddy trust` once so your browser trusts Caddy's certificates (it asks for your password).
Then, in `.env`:

```
FINPANEL_PUBLIC_URL=https://finpanel.localhost:8443
FINPANEL_TRUSTED_PROXIES=<the gateway found above>/32
```

Restart finpanel (`docker compose up -d`) and open `https://finpanel.localhost:8443`. Names
ending in `.localhost` point at your own computer; if your browser can't find the name, add
`127.0.0.1 finpanel.localhost` to your hosts file. `FINPANEL_ENV` can stay `production`.

## Enable Banking setup

finpanel connects to banks through [Enable Banking](https://enablebanking.com), a PSD2
open-banking aggregator. **Every self-hoster registers their own Enable Banking
application** — finpanel ships none, so there is nothing to share between instances and
nothing to leak if one is compromised.

Admin → Integrations (and the first-run wizard) walks through it under "Set up step by
step". The numbers from 1 to 5 match the steps of the control panel's "Add a new
application" form:

1. Decide: Sandbox (test banks only) or Production (your real banks). Production needs an
   `https://` address. In [Enable Banking's control panel](https://enablebanking.com/cp/applications),
   click "Add a new application" and, under step 1, pick that environment.
2. Under step 2, choose "Generate outside the browser and import public certificate".
   finpanel makes its own key (see step 5).
3. Under step 3, fill in "Application name" and paste the callback URL finpanel shows into
   "Allowed redirect URLs (one per line)". Production also asks for "Application
   description", "Email for data protection matters" (where Enable Banking sends
   data-protection notices), "Privacy URL of the application" and "Terms URL of the
   application". finpanel shows two short texts to publish somewhere public (a public gist
   works); paste their links into the last two.
4. **Skip step 4** (the openssl commands): they would make a different key, which finpanel
   can't use. finpanel makes its own key pair in the next step.
5. Paste finpanel's public certificate into the box under step 5 ("Put your newly generated
   public certificate here") and click "Register". Click **Generate key pair** first if
   there is none, then **Copy**. It's not your browser's HTTPS certificate.
6. The new application appears as a card at the top of "API applications". Paste its
   Application ID into finpanel, click Save, then Test connection.
7. Production only: on the new application's card, click "Link accounts" and link your own
   bank accounts (you sign in at your bank). The card shows "Account Information" with a
   "Restricted" badge: restricted production only reaches the accounts you link there,
   which is all a household needs. You don't need "Request unrestriction".

finpanel signs every request to Enable Banking with an RS256 JWT whose `kid` is that
application id; the private key never leaves the server and is encrypted at rest with the
master key (see below).

**The callback URL is built from `FINPANEL_PUBLIC_URL`, never guessed from the browser:**
it's that address followed by `/api/v1/banking/callback`. A plain `http://` address only
works with `FINPANEL_ENV=development`, and only for a Sandbox application: Enable Banking
refuses `http://` callback URLs for Production. To use real banks on one computer, see
"On a single computer" above. Get the address wrong — say, leave `FINPANEL_PUBLIC_URL` at an
old address while actually running behind a proxy — and Enable Banking rejects every
sign-in with a redirect mismatch. The guide always shows the exact string the server will
send; register that value, verbatim, and nothing else.

If finpanel's address changes later (http to https, or a move to another machine), add the
new callback URL to the application's "Allowed redirect URLs" (the card's ⋮ menu, "Edit").
Until then, reconnecting a bank fails, and finpanel says which address to add.

**Read this before spending a weekend on it: Sandbox and Production see different banks,
and an application can't move between them.** A Sandbox application sees only test banks
(mock institutions and a few demo banks). Your real bank is reachable only from a
Production application. There is no upgrade path: Production is a second application,
registered from scratch. Enable Banking's restricted production mode is free for personal,
non-commercial use and reaches the accounts you link to the application (step 7). Anyone
who builds their whole setup against Sandbox will discover, only at the end, that their own
bank was never reachable.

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
commands. A restored instance's bell can show "Last automatic backup was … ago" or "No
automatic backup has succeeded yet" until its next automatic backup or Back up now.

### Automatic backups

The worker also backs up on its own, into the same `backups` folder and in the same format,
so the restore steps above work unchanged. By default it runs every day at 03:00 UTC (the
containers' clock) and keeps the 14 newest automatic backups. Change it in **Admin →
Backups**:

- **Schedule:** Off, Every day, or Every week, on Sunday.
- **Time (UTC):** when it runs, in UTC. The page shows the same time on your device beside it.
- **Automatic backups to keep:** 1 to 365.

Automatic backups are named `finpanel-auto-<timestamp>.sql.enc`, the timestamp in UTC down to
the microsecond (`finpanel-auto-20260101-030000-123456.sql.enc`). Only those are ever deleted,
oldest first, and only after a new one has been written. The ones you make with
`docker compose run --rm backup` are never deleted. Admin → Backups also shows the last
successful and the next backup, in UTC and in your device's time, and has **Back up now**.
A backup made with Back up now counts as automatic: it is named and deleted like the scheduled
ones. Admin → Jobs lists the same job. While a schedule is on, the notification bell says so
if a backup fails or none has succeeded for twice the interval. Automatic backups leave out
the job history shown in Admin → Jobs.

On Linux (including a folder inside WSL), the worker writes as its own user. Create the
folder yourself before the first `docker compose up`, give the worker your group and group
write on it, then start:

```bash
mkdir -p backups
echo "FINPANEL_BACKUP_GID=$(id -g)" >> .env
chmod g+w backups
docker compose up -d
```

If Docker already created `backups` (it does so as root on the first `up` when the folder is
missing, and `chmod` then fails), make it yours first with
`sudo chown "$(id -u):$(id -g)" backups`, then run the last three lines.

Its files are then yours to read (mode 640, your group). Docker Desktop on macOS and Windows
needs none of this.

Automatic backups protect you from mistakes and a broken database, not from losing this
machine. Copy the `backups` folder somewhere else as well, and keep your encryption key
apart from it.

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
