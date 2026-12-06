# Backups and your encryption key

finpanel backs itself up every day on its own. It can also send each backup to your Google Drive, and you can restore a backup from the browser. You can also back up and restore by hand. Both run in a small container beside the database, so your computer needs only Docker (Docker Desktop on macOS and Windows; Compose 2.23.1 or later) and the `finpanel` folder: no bash, make or openssl. Run the commands below from the `finpanel` folder in any terminal, PowerShell included.

## Back up by hand

```bash
docker compose run --rm --build backup
```

That writes `backups/finpanel-<timestamp>.sql.enc` (the timestamp is UTC) and a `.hmac` sidecar beside it, readable only by you where the file system has permissions. Keep the two files together: restore checks the `.hmac` before any of the backup reaches the database.

`--build` keeps the backup image in step with your copy of finpanel, and takes a second once built. `make backup` is a shortcut for the same command, where `make` is installed.

## Restore

The simplest way is from the browser: see [Restore from the browser](#restore-from-the-browser). On the command line, stop the api and the worker, restore, then start everything again:

```bash
docker compose stop api worker
docker compose run --rm --build restore backups/finpanel-20260101-120000.sql.enc
docker compose up -d
```

- Restore reads files from the `backups` folder only. On Windows, `backups\finpanel-….sql.enc` works too.
- Restore loads the backup as finpanel's own database user (`finpanel_app`, see [Install](install.md#where-your-data-lives)), never as the database's administrator, and refuses any command in the file that isn't SQL (a shell command, a switch to another database): a backup someone tampered with, even with your key, can't reach beyond finpanel's database. Whatever database user the backup was made with, its tables then belong to `finpanel_app`.
- Unlike a restore from the browser, it doesn't first load the backup into a separate database to check that it holds only finpanel's own tables and database code: whatever SQL the file holds runs in finpanel's database, as `finpanel_app`. Anyone who knows your key can make a file that passes the `.hmac` check, so restore this way only backups you made yourself.
- Restore refuses a database that already holds finpanel's tables, and every finpanel that has started once does, a new one included. Add `--replace` (`docker compose run --rm --build restore --replace backups/finpanel-….sql.enc`) to swap the current contents for the backup's in a single transaction: on any error, nothing changes.
- `make restore FILE=backups/<file>.sql.enc` is a shortcut for the same command; add `REPLACE=1` for `--replace`.
- After a restore, the notification bell can say "Last automatic backup was … ago" or "No automatic backup has succeeded yet" until the next automatic backup or **Back up now**.

## Automatic backups

The worker also backs up on its own, into the same `backups` folder and in the same format, so the restore steps above work unchanged. By default it runs every day at 03:00 UTC (the containers' clock) and keeps the 14 newest automatic backups. Change it in **Admin → Backups**:

- **Schedule:** Off, Every day, or Every week, on Sunday.
- **Time (UTC):** when it runs, in UTC. The page shows the same time on your device beside it.
- **Automatic backups to keep:** 1 to 365.

Automatic backups are named `finpanel-auto-<timestamp>.sql.enc`, the timestamp in UTC down to the microsecond (`finpanel-auto-20260101-030000-123456.sql.enc`).

- Only automatic backups are ever deleted, oldest first, and only after a new one has been written. The ones you make with `docker compose run --rm backup`, and the safety copies a restore makes first (`finpanel-manual-…`, see [Restore from the browser](#restore-from-the-browser)), are never deleted.
- **Back up now** in Admin → Backups makes one straight away. It counts as automatic: it is named and deleted like the scheduled ones.
- Admin → Backups shows the last successful and the next backup, in UTC and in your device's time. Admin → Jobs lists the same job.
- If the computer was asleep or off at the backup's time, the backup runs once it's awake again.
- While a schedule is on, the notification bell says so if a backup fails, or if none has succeeded for twice the interval.
- A backup holds all of finpanel's data, every table of its database (the in-app backups leave out the job history, see below): accounts, balances and transactions, categories and rules, imports, the monthly plan and closed months, utilities, trackers, investments (prices, exchange rates, logos and sectors included), net worth, children's savings, logins with their two-factor setup, settings and stored keys (encrypted), and the audit log. A test restores a backup holding something in every table and checks each comes back row for row.
- A backup doesn't hold your encryption key or your `.env` file. Without the key, a backup can't be opened: keep it apart from the backups (see [Your encryption key](#your-encryption-key)), and keep a copy of `.env` if you changed it.
- The backups finpanel makes itself (automatic ones, **Back up now** and the safety copy before a restore) leave out the job history shown in Admin → Jobs, and with it any job still waiting to run when the backup was made; one made with `docker compose run --rm backup` keeps both. After restoring one, a logo finpanel hadn't fetched yet comes with the next daily run (23:30 UTC). A recalculation of past investment values that was still waiting (after a backdated trade or an import) doesn't run: those days' stored values, and a closed month's investments figure, stay as they were until a trade dated on or before them is recorded or deleted. The Investments page's change figures are worked out from your trades, so they are right either way.

Automatic backups protect you from mistakes and a broken database, not from losing this computer. Copy the `backups` folder somewhere else as well, or [send each backup to Google Drive](#copies-on-google-drive), and keep your encryption key apart from them.

## Copies on Google Drive

finpanel can send each automatic backup, and each **Back up now**, to a folder in your own Google Drive, so losing this computer doesn't lose your data. Each backup is encrypted with your encryption key before it leaves: Google sees only the folder's and the files' names, sizes and dates.

Setting it up takes about ten minutes, once. The [Google Drive guide](google-drive.md) walks through it, and finpanel shows the same guide beside the Google Drive card in **Admin → Integrations**. In short:

1. In a free Google Cloud project of your own, you register finpanel with Google, publish it (Google first asks for a home page, a privacy policy and terms of service: finpanel's own pages on GitHub will do), and create a **client ID and secret** for it, of the type *TVs and Limited Input devices*. Google calls this pair an *OAuth client*, so you'll see that name on its pages. It is what lets finpanel ask Google for access to your Drive, and it is yours alone.
2. You paste the client ID and secret into the Google Drive card in Admin → Integrations, and save.
3. You choose **Connect Google Drive**, then approve on Google's page by entering the short code finpanel shows.

It works whatever address you open finpanel at, even one only your own devices can reach: finpanel contacts Google, never the other way round.

- **Only its own files.** finpanel asks Google only for the `drive.file` permission: it sees the folder it created and the files it put there, nothing else in your Drive. You can move or rename the folder in Drive. If you delete it (or move it to the bin), uploads stop until you choose **Reconnect** on the Google Drive card, which makes a new one.
- **How many stay there.** **Backups kept on Google Drive**, in Admin → Backups (1 to 30, 2 by default), counts apart from **Automatic backups to keep**. Once a new backup and its `.hmac` have both arrived, older ones in the folder are deleted. finpanel deletes only its own `finpanel-auto-…` files, never anything else in the folder, and never after a failed upload.
- **When an upload fails.** If finpanel can't reach Google, it tries again 10, 25 and 45 minutes after the failure, then waits for the next backup. A full Drive waits for the next backup too. If Google stopped accepting finpanel (you removed its access, or the app was left in *Testing*, where Google ends the access after 7 days: see the guide's step "Publish the app"), choose **Reconnect** on the Google Drive card in Admin → Integrations. Admin → Backups and the notification bell say which it is.
- **Safety copies stay here.** The safety copy finpanel makes before a restore is never sent to Google Drive.
- **One finpanel per folder.** Two finpanels connected to the same folder delete each other's backups. A restore onto a new computer brings the connection with it (see [Restore from the browser](#restore-from-the-browser)): if the old computer still runs finpanel, stop finpanel there with `docker compose down` in its `finpanel` folder. Don't choose **Disconnect** on the old one: both use the same access, so Disconnect ends it for the new one too, and you would then have to choose **Reconnect** there.
- **Disconnect**, on the Google Drive card, stops sending backups. The ones already in your Drive stay there.

## Restore from the browser

finpanel restores a backup from two places: Admin → Backups, and a new finpanel's first screen. The backup can be one finpanel made on its own or with **Back up now**, or one made with `docker compose run --rm backup`. Both places ask for:

- the backup's two files: the `.sql.enc`, and its check file, the `.sql.enc.hmac` saved beside it. From Google Drive, download both; if Drive gives you one `.zip`, open it first.
- the encryption key finpanel had when it made the backup (see [Your encryption key](#your-encryption-key)).

A backup over 200 MB restores only from [the command line](#restore). You can try a restore 5 times an hour.

**Admin → Backups → Restore from a backup**, while you are signed in, also asks for your password and for "replace everything" typed out. Once it has checked that the two files belong together and that your key opens them (a wrong key stops there, before anything else), finpanel saves a safety copy of today's data in the backups folder, named `finpanel-manual-<timestamp>.sql.enc`, so you can go back. finpanel never deletes it and never sends it to Google Drive: delete it yourself once you no longer need it. If a restore is refused after that, Admin → Backups may show the safety copy as the **Last successful backup**: it is a real backup.

The safety copy is encrypted with today's encryption key, and only that key opens it. When the backup brings another key:

- if finpanel made today's key itself (the usual case), it keeps it for you, beside its key, as `master.key.before-restore-<timestamp>`, with the same timestamp as the safety copy. finpanel never deletes it. To read it, in the `finpanel` folder: `docker compose exec api ls /data`, then `docker compose exec api cat /data/master.key.before-restore-<timestamp>`. Save it in your password manager, not beside the backups: like any key, it must not sit with the backups it opens.
- if you set today's key yourself (`FINPANEL_MASTER_KEY` or `FINPANEL_MASTER_KEY_FILE` in `.env`), finpanel keeps nothing: save a copy of today's key before you restore.

**A new finpanel's first screen** asks how you want to start: **Set up a new finpanel**, or **Restore from a backup**. Restore from a backup asks for the backup's two files, your key and the **setup token**, the same one a new setup asks for: it is in finpanel's api log (`docker compose logs api`, see [Install](install.md#4-get-the-setup-token)). This screen shows only while finpanel has no login: on a new install, or after you [start over with a new login](reset-login.md). A new install has nothing to keep, so it makes no safety copy. After starting over, the data still there is saved first, as above.

Either way, finpanel first checks that the two files belong together and that your key opens them (before the safety copy), then loads the backup into a separate, temporary database. There it checks that the backup holds only finpanel's own tables and database code, brings a backup from an older finpanel up to date (one from a newer finpanel is refused: update finpanel first), and checks that your key opens the secrets stored in it. Only then does it put the restored database in place of the current one, so any refusal leaves your data exactly as it was. For those few minutes, finpanel's worker (the part that runs backups and bank syncs in the background) pauses; a backup or sync already running finishes first.

finpanel then restarts by itself: Docker starts it again (`restart: unless-stopped` in `docker-compose.yml`). This usually takes a minute, and the page then opens sign-in. Everyone signs in with the logins and two-factor from the backup.

A restore brings back the backup's settings too, Admin → Integrations included, Google Drive's connection as well: as they were when the backup was made. A backup from before you connected Google Drive leaves it disconnected; one from before a **Reconnect** may show it as not working until you choose Reconnect again.

### The encryption key

finpanel takes on the backup's key. If finpanel made its own key (the usual case), the restore replaces it with the key you pasted, and the restart finishes everything.

If you set the key yourself, with `FINPANEL_MASTER_KEY` or `FINPANEL_MASTER_KEY_FILE` in `.env`, finpanel can't change it. When the key you pasted differs, your data is restored, but finpanel can't open it until it has that key: the page says **Finish the restore**, and so does Admin → Backups. Until then, automatic backups and bank syncs stay paused, and **Back up now** waits too, because finpanel's worker can't read the restored data with the old key. To finish:

1. In the `finpanel` folder, open `.env` and set `FINPANEL_MASTER_KEY` to the key you used for the restore. If `.env` sets `FINPANEL_MASTER_KEY_FILE` instead, put the key in that file.
2. In the same folder, run:

   ```bash
   docker compose up -d --force-recreate api worker
   ```

   `--force-recreate` makes Docker start both again with what `.env` now says.

Backups and syncs start again once finpanel is back. Sign in with the backup's login.

### If finpanel doesn't come back

The restart relies on Docker starting finpanel again. If you don't run finpanel with Docker, or its api runs with `uvicorn --reload` (as `make dev` does), it doesn't come back by itself. After 2 minutes the page says so and shows the command: restart finpanel yourself, with `docker compose up -d --force-recreate api worker` in the `finpanel` folder, or by stopping and starting it however you run it. Under `make dev`, restart it with `docker compose -f docker-compose.yml -f docker-compose.dev.yml restart api worker` instead: the page's command would start the api and worker with the production settings. Until it restarts, every restore and every new setup answers that a restore is already running.

### The database user

finpanel restores as its own database user, `finpanel_app`, which `db-init` sets up (see [Install](install.md#where-your-data-lives)): it may create databases and users, as a restore needs, without being the database's administrator. Whatever database user a backup was made with, its tables then belong to `finpanel_app`, so a backup from an older finpanel, made while the administrator (`POSTGRES_USER`) owned everything, restores too. If the restore is refused with "This backup belongs to another database user.", set `POSTGRES_USER` in `.env` to the old machine's (`finpanel` unless you changed it), run `docker compose up -d`, and restore again.

While a restore puts the restored database in place, finpanel ends its own connections to the current one. It can't end the administrator's: if you have a database prompt open (`docker compose exec db psql …`), close it first, or the restore stops with nothing changed.

### If you changed who may log in to the database

So that a tampered backup can't reach beyond it, finpanel loads the backup as a temporary database user that it creates for that one restore and deletes afterwards. That user logs in to the database with a password, over the network Docker sets up between finpanel's containers. The database as `docker-compose.yml` sets it up lets any database user log in that way.

If you changed the database's login rules (its `pg_hba.conf` file) so that only finpanel's own database user (`finpanel_app`) may log in, the temporary user is turned away. Every restore from the browser then stops with "finpanel couldn't read this backup in, so nothing changed", and your data stays as it was. Restore from [the command line](#restore) instead, or let any database user log in with a password from finpanel's own network again.

### If finpanel stopped in the middle of a restore

Putting the restored database in place takes a moment. If finpanel stopped right then (a power cut, say), its next start sorts it out: when the current database is missing and exactly one old copy named `<POSTGRES_DB>_old_<timestamp>` exists (for example `finpanel_old_20261019031500`), finpanel renames that copy back before anything else. That copy is your data from before the restore: restore the backup again if you still want it. If it finds several, it leaves them all and says so in the api log (`docker compose logs api`). Then put back the one you want by hand. Open the database's prompt:

```bash
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d postgres'
```

At the `postgres=#` prompt, type this with your names (`finpanel` is the default `POSTGRES_DB`), then `\q` to leave:

```sql
ALTER DATABASE "finpanel_old_20261019031500" RENAME TO finpanel;
```

Then run `docker compose restart api worker`. Old copies left behind are deleted at a later start, once the current database opens with finpanel's key.

## On Linux

On Linux (including a folder inside WSL), the worker writes as its own user. The `backups` folder comes with the download, owned by you (`mkdir -p` below creates it only if it's missing). Before the first `docker compose up`, give the worker your group, and your group read, write and search on the folder, then start:

```bash
mkdir -p backups
echo "FINPANEL_BACKUP_GID=$(id -g)" >> .env
chmod g+rwx backups
docker compose up -d
```

If Docker already created `backups` (it does so as root on the first `up` when the folder is missing, and `chmod` then fails), make it yours first with `sudo chown "$(id -u):$(id -g)" backups`, then run the last three lines.

Its files are then yours to read (mode 640, your group). Docker Desktop on macOS and Windows needs none of this.

`FINPANEL_BACKUP_DIR` in `.env` moves the backups folder elsewhere; the same applies to that folder.

## Your encryption key

finpanel encrypts every secret it stores (the bank private key, provider API keys, Google Drive's client secret and connection, and two-factor secrets) with an **encryption key**, also called the master key. Recovery codes aren't encrypted: finpanel keeps only a one-way hash of each, which can't be turned back into the code.

- On first start, finpanel generates one and keeps it in `/data/master.key` on the `key-data` volume, separate from the database volume, so a copy of the database alone reveals nothing.
- The setup wizard shows the key once and asks you to save it, for example in a password manager. It is shown only during setup, and for at most 24 hours after the first login was created. Adding or removing people does not show it again. Every display is recorded in the audit log.
- While you still have the computer finpanel runs on, `docker compose exec api cat /data/master.key`, run in the `finpanel` folder, prints a generated key.
- A restore from the browser that makes a safety copy (from Admin, or from the first screen after you start over) and brings another key keeps the generated key it replaces as `/data/master.key.before-restore-<timestamp>`, the key to that safety copy (see [Restore from the browser](#restore-from-the-browser)). A new install has no safety copy, so it keeps no key. finpanel never uses a kept key as its key, and never deletes it.
- To manage the key yourself instead, set `FINPANEL_MASTER_KEY` (32 random bytes as base64: `openssl rand -base64 32`) or `FINPANEL_MASTER_KEY_FILE` in `.env` before the first start. It then takes precedence and is never displayed.

A backup is a `pg_dump` encrypted with `openssl enc` (AES-256-CBC, PBKDF2) using a password derived from that key, plus the `.hmac` sidecar that restore verifies before any SQL reaches the database. The command-line backup and restore (`docker compose run … backup` and `restore`) use `FINPANEL_MASTER_KEY` from `.env` when it is set, else the generated key on the `key-data` volume. They don't read `FINPANEL_MASTER_KEY_FILE`: if you use that, also set the same key as `FINPANEL_MASTER_KEY`. A restore from the browser uses the key you paste.

### Changing the key

If you think someone saw your key, change it. finpanel then makes a new inner key, encrypts every stored secret again with it, and deletes what the old key could open, in one step: if anything fails before that step, nothing changes. In the `finpanel` folder, stop finpanel first:

```bash
docker compose stop api worker
```

- **finpanel generated your key** (you never set `FINPANEL_MASTER_KEY`): run

  ```bash
  docker compose run --rm api python -m finpanel.rotate_key
  ```

  It makes a new key in `/data/master.key` and keeps the old one beside it as `/data/master.key.before-rotate-<date>`. Start finpanel again with `docker compose up -d`, then save the new key where you keep the old one: `docker compose exec api cat /data/master.key` prints it.
- **You set the key yourself**: run the same command, and type the new key twice when it asks (32 random bytes as base64). To make one, `docker compose run --rm -T api python -c "import base64, os; print(base64.b64encode(os.urandom(32)).decode())"` prints a new key; copy it into your password manager first. To pass it from a file instead, write the file so only you can read it, for example `(umask 077; docker compose run --rm -T api python -c "import base64, os; print(base64.b64encode(os.urandom(32)).decode())" > new.key)`, then run `docker compose run --rm -T api python -m finpanel.rotate_key < new.key`. Put the new key in `.env` as `FINPANEL_MASTER_KEY` (or in the file `FINPANEL_MASTER_KEY_FILE` names), save a copy, delete `new.key`, then run `docker compose up -d`.

With `make` installed, `make rotate-master-key` (or `make rotate-master-key < new.key`) stops finpanel and runs the same command.

Once the change is done, finpanel can't read its stored secrets with the old key, so start it with the new one. The key never goes on a command line, so it doesn't show in your shell history or the computer's list of running processes. If the command stops after the database was told to save the change (a lost connection, Ctrl-C at the very end), it says so and keeps both keys: delete neither. A generated key sorts itself out at the next `docker compose up -d`, which keeps whichever key opens your data. A key you set: start with the new one, and if finpanel says the key doesn't match, with the old one.

**Backups made before the change still need the old key.** Keep the old key as long as you keep those backups. Backups made after the change use the new key. To restore an older one:

- **From the browser**, paste the old key ([The encryption key](#the-encryption-key)). If finpanel generated its key, it takes on the old key with the restore.
- **On the command line**, the restore uses the key finpanel has now, so first set the old key as `FINPANEL_MASTER_KEY` in `.env`. Keep it set afterwards: finpanel then starts with the old key. To go back to a generated key instead, put the old key back in `/data/master.key` (the copy kept as `master.key.before-rotate-<date>` holds it: `docker compose run --rm api cp /data/master.key.before-rotate-<date> /data/master.key`), then remove `FINPANEL_MASTER_KEY` from `.env` before you start finpanel again.

Either way, the restored finpanel uses the old key again, so change it once more afterwards.

**Losing the key** keeps your transactions, categories and settings, but every stored secret (two-factor secrets, the bank private key, provider API keys, the Google Drive connection) becomes permanently unreadable, and existing backups can no longer be decrypted. Two-factor sign-in stops working too, recovery codes included: finpanel reads the two-factor secret before it checks a recovery code. To get back in, [start over with a new login](reset-login.md). Keep the key backed up somewhere other than the database backups themselves.

## Restore on a new machine

1. [Install finpanel](install.md) on the new machine and start it. Keeping the old machine's `POSTGRES_USER` in `.env` (`finpanel` unless you changed it) is safest for a backup from an older finpanel.
2. Open finpanel. On its first screen, choose **Restore from a backup**, then give it the backup's two files, your saved key and the setup token from `docker compose logs api`.
3. Sign in as before.

The restored finpanel is already connected to the same Google Drive folder as the old one. If the old machine still runs finpanel, stop it there (`docker compose down` in its `finpanel` folder): two finpanels sending to one folder delete each other's backups. The sign-in page after the restore says so, and so does Admin → Backups until you dismiss it. Don't choose **Disconnect** on the old one: both use the same access, so Disconnect ends it for the new one too (then choose **Reconnect** on the new one).

On the command line instead: before the first start, set your saved key as `FINPANEL_MASTER_KEY` in `.env`, copy the backup and its `.hmac` into the new `backups` folder, run `docker compose up -d`, then follow [Restore](#restore) with `--replace`.

Next: keep copies off this computer by [sending each backup to Google Drive](google-drive.md).
