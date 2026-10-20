# Backups and your encryption key

finpanel backs itself up every day on its own. You can also back up and restore by hand. Both run in a small container beside the database, so your computer needs only Docker (Docker Desktop on macOS and Windows; Compose 2.23 or later) and the `finpanel` folder: no bash, make or openssl. Run the commands below from the `finpanel` folder in any terminal, PowerShell included.

## Back up by hand

```bash
docker compose run --rm --build backup
```

That writes `backups/finpanel-<timestamp>.sql.enc` (the timestamp is UTC) and a `.hmac` sidecar beside it, readable only by you where the file system has permissions. Keep the two files together: restore checks the `.hmac` before any of the backup reaches the database.

`--build` keeps the backup image in step with your copy of finpanel, and takes a second once built. `make backup` is a shortcut for the same command, where `make` is installed.

## Restore

Stop the api and the worker, restore, then start everything again:

```bash
docker compose stop api worker
docker compose run --rm --build restore backups/finpanel-20260101-120000.sql.enc
docker compose up -d
```

- Restore reads files from the `backups` folder only. On Windows, `backups\finpanel-….sql.enc` works too.
- Restore refuses a database that already holds data. Add `--replace` (`docker compose run --rm --build restore --replace backups/finpanel-….sql.enc`) to swap the current contents for the backup's in a single transaction: on any error, nothing changes.
- `make restore FILE=backups/<file>.sql.enc` is a shortcut for the same command; add `REPLACE=1` for `--replace`.
- After a restore, the notification bell can say "Last automatic backup was … ago" or "No automatic backup has succeeded yet" until the next automatic backup or **Back up now**.

## Automatic backups

The worker also backs up on its own, into the same `backups` folder and in the same format, so the restore steps above work unchanged. By default it runs every day at 03:00 UTC (the containers' clock) and keeps the 14 newest automatic backups. Change it in **Admin → Backups**:

- **Schedule:** Off, Every day, or Every week, on Sunday.
- **Time (UTC):** when it runs, in UTC. The page shows the same time on your device beside it.
- **Automatic backups to keep:** 1 to 365.

Automatic backups are named `finpanel-auto-<timestamp>.sql.enc`, the timestamp in UTC down to the microsecond (`finpanel-auto-20260101-030000-123456.sql.enc`).

- Only automatic backups are ever deleted, oldest first, and only after a new one has been written. The ones you make with `docker compose run --rm backup` are never deleted.
- **Back up now** in Admin → Backups makes one straight away. It counts as automatic: it is named and deleted like the scheduled ones.
- Admin → Backups shows the last successful and the next backup, in UTC and in your device's time. Admin → Jobs lists the same job.
- While a schedule is on, the notification bell says so if a backup fails, or if none has succeeded for twice the interval.
- Automatic backups leave out the job history shown in Admin → Jobs.

Automatic backups protect you from mistakes and a broken database, not from losing this computer. Copy the `backups` folder somewhere else as well, and keep your encryption key apart from it.

## On Linux

On Linux (including a folder inside WSL), the worker writes as its own user. Create the folder yourself before the first `docker compose up`, give the worker your group and group write on it, then start:

```bash
mkdir -p backups
echo "FINPANEL_BACKUP_GID=$(id -g)" >> .env
chmod g+w backups
docker compose up -d
```

If Docker already created `backups` (it does so as root on the first `up` when the folder is missing, and `chmod` then fails), make it yours first with `sudo chown "$(id -u):$(id -g)" backups`, then run the last three lines.

Its files are then yours to read (mode 640, your group). Docker Desktop on macOS and Windows needs none of this.

`FINPANEL_BACKUP_DIR` in `.env` moves the backups folder elsewhere; the same applies to that folder.

## Your encryption key

finpanel encrypts every secret it stores (the bank private key, provider API keys and two-factor secrets) with an **encryption key**, also called the master key. Recovery codes aren't encrypted: finpanel keeps only a one-way hash of each, which can't be turned back into the code.

- On first start, finpanel generates one and keeps it in `/data/master.key` on the `key-data` volume, separate from the database volume, so a copy of the database alone reveals nothing.
- The setup wizard shows the key once and asks you to save it, for example in a password manager. It is shown only during setup, and for at most 24 hours after the login was created. Every display is recorded in the audit log.
- While you still have the computer finpanel runs on, `docker compose exec api cat /data/master.key`, run in the `finpanel` folder, prints a generated key.
- To manage the key yourself instead, set `FINPANEL_MASTER_KEY` (32 random bytes as base64: `openssl rand -base64 32`) or `FINPANEL_MASTER_KEY_FILE` in `.env` before the first start. It then takes precedence and is never displayed.

A backup is a `pg_dump` encrypted with `openssl enc` (AES-256-CBC, PBKDF2) using a password derived from that key, plus the `.hmac` sidecar that restore verifies before any SQL reaches the database. Backup and restore use `FINPANEL_MASTER_KEY` from `.env` when it is set, else the generated key on the `key-data` volume. They don't read `FINPANEL_MASTER_KEY_FILE`: if you use that, also set the same key as `FINPANEL_MASTER_KEY`.

**Losing the key** keeps your transactions, categories and settings, but every stored secret (two-factor secrets, the bank private key, provider API keys) becomes permanently unreadable, and existing backups can no longer be decrypted. Two-factor sign-in stops working too, recovery codes included: finpanel reads the two-factor secret before it checks a recovery code. To get back in, [start over with a new login](reset-login.md). Keep the key backed up somewhere other than the database backups themselves.

## Restore on a new machine

1. [Install finpanel](install.md) on the new machine, up to and including creating `.env`, but don't start it yet.
2. In `.env`, set your saved key as `FINPANEL_MASTER_KEY`, and keep the old machine's `POSTGRES_USER` (the backup assigns its tables to that user).
3. Copy your backup (the `.sql.enc` file and its `.hmac`) into the new `backups` folder.
4. Run `docker compose up -d`, then follow [Restore](#restore) with `--replace`.
