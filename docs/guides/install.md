# Install finpanel

finpanel runs in Docker. On macOS and Windows you need only two programs:

- [Docker Desktop](https://www.docker.com/products/docker-desktop/). It includes Docker Compose; finpanel needs Compose 2.23.1 or later, which any current Docker Desktop has.
- [Git](https://git-scm.com/downloads), to download finpanel and to update it later.

Everything else (the database, the part that serves finpanel's pages, the backup tools) runs inside containers. You don't need Python, Node, make, bash or openssl on your computer.

You also need:

- **An authenticator app on your phone**, such as the one in your password manager, Google Authenticator or Microsoft Authenticator. Everyone signs in with a code from one, and the setup wizard asks you to set it up right after your password.
- **A computer that stays on**, or wakes up often. Bank syncs and backups run in the background; one missed while the computer slept runs once it's awake again. finpanel runs on Apple Silicon and Intel Macs, Windows and Linux.
- **A few GB of free disk.** finpanel's images take about 1.5 GB, plus your data and its backups. Once running, it uses a few hundred MB of memory.

Docker Desktop must be running for finpanel to run. To have it start on its own after a restart, turn on starting Docker Desktop when you sign in, in Docker Desktop's Settings → General.

On Linux, see [Linux notes](#linux-notes) first.

## 1. Download finpanel

Open a terminal: Terminal on macOS, PowerShell on Windows. Then:

```bash
git clone https://github.com/Twody7/finpanel.git
cd finpanel
```

Run every command in this guide, and in the other guides, from this `finpanel` folder.

## 2. Create your settings file

Copy the example settings to `.env`.

On macOS:

```bash
cp .env.example .env
```

On Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Open `.env` in any text editor (`open -e .env` on macOS, `notepad .env` on Windows) and set:

- `POSTGRES_PASSWORD`: the password of the database's administrator, `POSTGRES_USER`. It is required, and must be set before the first start. Use letters and digits only (it is placed inside a URL), and make it long, for example 48 characters from your password manager. On macOS, `openssl rand -hex 24` prints one. In PowerShell:

  ```powershell
  $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | % { $_.ToString('x2') })
  ```

  The database keeps the password it was first started with: changing it in `.env` later stops finpanel from connecting (see [Troubleshooting](#troubleshooting)).
- `FINPANEL_PUBLIC_URL`: the address you will open finpanel at. Enable Banking's redirect URL is built from it, never guessed from the browser. Don't leave the example address: finpanel would point you at it.
- `FINPANEL_ENV`: keep `production` (the default) for any finpanel reachable over a network. `development` relaxes only the HTTPS requirement, and is for local or development use only.

In production, `FINPANEL_PUBLIC_URL` must start with `https://`. To try finpanel on this computer before you set up HTTPS, set:

```
FINPANEL_ENV=development
FINPANEL_PUBLIC_URL=http://localhost:8080
```

Then open finpanel at exactly that address, `http://localhost:8080`. finpanel's sign-in cookie only works over `https://`, and browsers make an exception for `localhost` alone: at this computer's network address, or from another device, sign-in doesn't stick. If sign-in keeps returning you to the sign-in page in Safari, use Chrome or Firefox until HTTPS is set up.

If another program already uses port 8080, set `FINPANEL_HTTP_PORT` to a free one, for example `FINPANEL_HTTP_PORT=8081`, and use the same port in `FINPANEL_PUBLIC_URL` (`http://localhost:8081`).

That trial works with test banks (an Enable Banking Sandbox application) only: Enable Banking refuses `http://` addresses for real banks. When you are ready for real banks, follow [Set up HTTPS](https.md), then set `FINPANEL_ENV=production` and your `https://` address. A Sandbox application can't be turned into a real-bank one: you then register a new, Production application.

Other settings in `.env` are optional and explained in the file itself.

## 3. Start finpanel

```bash
docker compose up -d
```

The first start builds finpanel's images, which takes a few minutes. Later starts take seconds.

Open `http://localhost:8080` (or the port you set, or your `https://` address once HTTPS is set up). If the page doesn't load, see [Troubleshooting](#troubleshooting). finpanel's first screen asks how you want to start:

- **Set up a new finpanel** opens the setup wizard, which creates your login and sets up its two-factor sign-in. Follow the steps below.
- **Restore from a backup** brings back a finpanel you had, from a backup and your encryption key. See [Restore on a new machine](backups.md#restore-on-a-new-machine).

## 4. Get the setup token

Both choices need a **setup token**, so nobody else can claim a fresh finpanel. finpanel makes one on its first start and prints it in the api's log. The wizard asks for it on its first step, and the restore screen asks for it beside the backup's files.

On macOS:

```bash
docker compose logs api | grep -A2 "setup token"
```

On Windows (PowerShell):

```powershell
docker compose logs api | Select-String "setup token" -Context 0,2
```

The token is the line under "enter this setup token when it asks for one". It is also stored in the api container at `/data/bootstrap-token`:

```bash
docker compose exec api cat /data/bootstrap-token
```

To choose the token yourself instead, set `FINPANEL_BOOTSTRAP_TOKEN` in `.env` before the first start.

## 5. Go through the setup wizard

The wizard has seven steps. Have your authenticator app ready before you start.

1. **Account**: the setup token, your username and a password. Then two-factor sign-in: scan the QR code with your authenticator app and enter its code. finpanel then shows your recovery codes: save them, tick "I have saved these codes", and continue.
2. **Encryption**: save your encryption key (below).
3. **Household**: its name, base currency, region and number format. **Track children's savings separately** is off unless you turn it on; you can change it later in Admin → General ([Children's savings](investments.md#childrens-savings)).
4. **People**: optional. Add the others in your household, each with a temporary password they replace at first sign-in, when they also set up their own two-factor. You can add people later in Admin → General.
5. **Integrations**: Enable Banking and the price providers. Enable Banking with real banks needs HTTPS first, so skip it for now unless you're trying test banks; price keys can go in now or later. The same cards are in Admin → Integrations.
6. **Categories**: a starter set. Rename, remove or add your own; you can change them any time in Admin → Categories.
7. **Review**: what each step ended up as. **Finish setup** opens the Dashboard.

### Save your encryption key

The wizard shows finpanel's **encryption key** once and asks you to save it, for example in your password manager. Do it: if the key is ever lost, your backups can no longer be decrypted, and the secrets finpanel stores (the bank key, provider API keys, the Google Drive connection and two-factor secrets) become unreadable. Two-factor sign-in then stops working, recovery codes included, and you [start over with a new login](reset-login.md). See [Backups and your encryption key](backups.md#your-encryption-key).

Keep a copy of your `.env` file too: finpanel can't reach its database without the password in it.

## Next steps

- [Set up HTTPS](https.md), needed for real banks.
- [Connect your banks](enable-banking.md) with Enable Banking. finpanel shows the same guide under Admin → Integrations.
- [Your first month](#your-first-month), below: roles, categories and rules.
- [Backups](backups.md): automatic from the first day; copy them somewhere else too, or send them to your Google Drive ([guide](google-drive.md)).
- [Investments](investments.md): record what you hold, or start from an XTB or DEGIRO export.

## Who can reach finpanel

finpanel's web port listens on `127.0.0.1` (this computer) only, so the intended way to reach it from elsewhere is a reverse proxy on the same computer, such as Caddy or Tailscale ([Set up HTTPS](https.md)).

- `FINPANEL_HTTP_PORT` changes the port (default `8080`) if another program already uses it. Use the same port in `FINPANEL_PUBLIC_URL` while you open finpanel at `http://localhost`, and in your proxy's settings once you have one.
- `FINPANEL_HTTP_BIND=0.0.0.0` makes the port listen on every network. Set it only when your HTTPS proxy runs on another machine, and never expose plain HTTP beyond that proxy.
- `FINPANEL_ALLOWED_HOSTS` lists other names finpanel answers at, separated by commas. finpanel answers only at the address in `FINPANEL_PUBLIC_URL`, at IP addresses and at local names such as `localhost`; any other name gets the error 421. See [Trust your proxy](https.md#trust-your-proxy).

## Stop, start and update

- Stop: `docker compose stop`. Start again: `docker compose up -d`.
- Never run `docker compose down -v` on a finpanel you want to keep: `-v` deletes the database and the encryption key with it.

To update to the latest version:

1. Make a backup first: **Back up now** in Admin → Backups, or `docker compose run --rm --build backup`.
2. Run `git pull`, then `docker compose up -d --build`.

`git pull` brings the newest version. Each release is listed, with what changed, on the [Releases page](https://github.com/Twody7/finpanel/releases): read it before you update. When the api starts, it brings the database up to date for the new version. That can't be undone: you can't go back to an older finpanel with the same data, and an older finpanel refuses a backup made by a newer one.

## Where your data lives

- The database is in a Docker volume named `<folder>_db-data`, after the folder finpanel runs from: `finpanel_db-data` for a checkout in `finpanel/`.
- The encryption key and the setup token are in the volume `<folder>_key-data`, as `master.key` and `bootstrap-token`. So is `database.password`, the password finpanel's own database user logs in with (see below).
- Backups are files in the `backups` folder inside the `finpanel` folder.
- Your settings, the database administrator's password included, are in `.env` in the `finpanel` folder.

finpanel doesn't use the database's administrator (`POSTGRES_USER`) for its work. Before the api starts, a short-lived container, `db-init`, makes sure finpanel has a database user of its own, `finpanel_app`: it may create databases and users, which a restore from the browser needs, but it can't run programs on the database's computer, read its files or change the database's settings. `db-init` gives it a random password, kept in `database.password`, and hands it finpanel's database. Only `db-init` logs in as the administrator, with `POSTGRES_PASSWORD`; the api and the worker never see that password. A finpanel installed before `finpanel_app` existed switches to it by itself the next time you run `docker compose up -d`.

`docker volume ls` lists the volumes.

## Uninstall

1. If you may want your data back one day, make a backup ([Backups](backups.md)), and copy it, its `.hmac` file, your encryption key and `.env` somewhere safe.
2. In the `finpanel` folder, delete the containers and both volumes, then finpanel's images:

   ```bash
   docker compose down -v
   docker image rm finpanel-api finpanel-web finpanel-backup
   ```

   `finpanel-backup` exists only if you ran the command-line backup or restore: "No such image" for it is harmless. If you set `FINPANEL_IMAGE_PREFIX`, the names start with it instead of `finpanel`.

3. Delete the `finpanel` folder, `backups` included.

## Troubleshooting

Start with what Docker says:

- `docker compose ps` lists finpanel's containers: `db`, `api`, `worker` and `web` should all be running, the api `healthy`. `docker compose ps -a` also lists `db-init`, which sets up finpanel's database user before the api starts and then exits: "Exited (0)" is how it should be.
- `docker compose logs -f api worker web` shows their logs as they come (Ctrl+C stops following). Most problems are named in the api's.
- `curl http://localhost:8080/api/v1/health` (or the port you set; `curl.exe` in PowerShell) answers `{"status":"ok"}` while the api runs.

Common problems:

- **`docker compose up` says to set `POSTGRES_PASSWORD` in `.env`**: it's empty. Set it as in [step 2](#2-create-your-settings-file).
- **"Bind for 127.0.0.1:8080 failed: port is already allocated"**: another program uses the port. Set `FINPANEL_HTTP_PORT` and the same port in `FINPANEL_PUBLIC_URL`, then `docker compose up -d`.
- **The page says "502 Bad Gateway"**, or doesn't load: the api isn't running. Look at `docker compose logs api`. If it repeats "FINPANEL_PUBLIC_URL must use https in production", either set your `https://` address ([Set up HTTPS](https.md)) or, to try finpanel on this computer, set `FINPANEL_ENV=development` as in [step 2](#2-create-your-settings-file). Then `docker compose up -d`.
- **The api doesn't start, and `docker compose logs db-init` says "password authentication failed"**: `POSTGRES_PASSWORD` changed after the first start, and the database still has the old one. Put the old one back in `.env`. Or, to keep the new one, set it in the database too: open its prompt with `docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d postgres'`, type `\password finpanel` (your `POSTGRES_USER`, `finpanel` by default), enter the new password twice, then `\q`, and run `docker compose up -d`.
- **Sign-in keeps returning to the sign-in page**: open finpanel at exactly the address in `FINPANEL_PUBLIC_URL`; over plain `http://`, only `localhost` works. In Safari, try Chrome or Firefox until HTTPS is set up.
- **On Linux, automatic backups fail with a permission error**: see [Backups on Linux](backups.md#on-linux).
- **A second finpanel on the same computer**, in another folder: set `FINPANEL_IMAGE_PREFIX` (say `FINPANEL_IMAGE_PREFIX=finpanel2`) and its own `FINPANEL_HTTP_PORT` in its `.env`, or its build replaces the first one's images.

## Linux notes

finpanel runs the same way with Docker Engine and its Compose plugin (2.23.1 or later) instead of Docker Desktop; use `cp` as on macOS. Run Docker without `sudo` by adding yourself to the `docker` group (Docker's post-installation steps for Linux), or put `sudo` before each `docker` command.

The `backups` folder comes with the download, owned by you. Before the first `docker compose up`, let the worker write to it (`mkdir -p` changes nothing when the folder is there, and creates it if you deleted it):

```bash
mkdir -p backups
echo "FINPANEL_BACKUP_GID=$(id -g)" >> .env
chmod g+rwx backups
docker compose up -d
```

[Backups](backups.md#on-linux) explains why, and what to do if Docker created the folder as root. Inside WSL on Windows, the same applies to a folder on the Linux side.

## Your first month

Once a bank is connected ([Enable Banking guide](enable-banking.md)), a few settings make finpanel follow your month. Each page also offers a short tour the first time you open it. The account menu plays them again: **Welcome tour** replays the quick look at where everything lives, and the item below it (**Expenses tour** on Expenses, for one) replays the tour of the page you are on.

- **Account roles**: in Admin → Accounts, open an account's **Manage** and give it a role: Everyday for the accounts that pay the bills, Savings or Investing for where the rest goes. New accounts ask for a name and a role as they arrive.
- **Show in Expenses**, in the same place, decides whether an account's entries are listed in Expenses. A role sets it (on for Everyday, off for Savings and Investing); you can change it.
- **Buffers and shares**: in Admin → Monthly plan, set each Everyday account's buffer and each Savings or Investing account's share of what's left. The Monthly plan page then works out each month's transfers.
- **Categorise**: in Expenses → Transactions, the entries rules haven't sorted wait in **To categorise**. Pick a category; **Create rule** sorts the next ones like it on their own. Expenses → Rules lists your rules.
- **Cash and other entries by hand**: **Add transaction** in Expenses → Transactions. For cash, first add a manual account in Admin → Accounts (**Add manually**, Physical cash).
- **Bills the plan should expect**: in Admin → Monthly plan, **Add recurring bill**, or mark a rule as recurring in Expenses → Rules.
- **People**: in Admin → General, the Household card's **Add person** gives someone a temporary password; they set their own password and two-factor at first sign-in.
- **Trackers** follow a project's money apart from your living costs, like a renovation or a rented flat. Create one in Admin → Trackers (**Add tracker**); a Trackers entry then shows in the menu.
- **Web search**: each entry from your bank can open a search for its cleaned-up description. Choose Google, DuckDuckGo or Bing under **Search engine** on the Web search card in Admin → Integrations. A Brave Search API key there, optional, shows results inside finpanel instead: **Set up Brave Search: step by step** shows how.
- **Spreadsheet history**: Expenses → Import brings in the year you tracked in a spreadsheet.
