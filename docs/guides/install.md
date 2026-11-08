# Install finpanel

finpanel runs in Docker. On macOS and Windows you need only two programs:

- [Docker Desktop](https://www.docker.com/products/docker-desktop/). It includes Docker Compose; finpanel needs Compose 2.23 or later, which any current Docker Desktop has.
- [Git](https://git-scm.com/downloads), to download finpanel and to update it later.

Everything else (the database, the part that serves finpanel's pages, the backup tools) runs inside containers. You don't need Python, Node, make, bash or openssl on your computer.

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

- `POSTGRES_PASSWORD`: the database password. It is required, and must be set before the first start. Use letters and digits only (it is placed inside a URL), and make it long, for example 48 characters from your password manager. On macOS, `openssl rand -hex 24` prints one.
- `FINPANEL_PUBLIC_URL`: the address you will open finpanel at. Enable Banking's redirect URL is built from it, never guessed from the browser.
- `FINPANEL_ENV`: keep `production` (the default) for any finpanel reachable over a network. `development` relaxes only the HTTPS requirement, and is for local or development use only.

In production, `FINPANEL_PUBLIC_URL` must start with `https://`. To try finpanel on this computer before you set up HTTPS, set:

```
FINPANEL_ENV=development
FINPANEL_PUBLIC_URL=http://localhost:8080
```

That works with test banks (an Enable Banking Sandbox application) only: Enable Banking refuses `http://` addresses for real banks. When you are ready for real banks, follow [Set up HTTPS](https.md), then set `FINPANEL_ENV=production` and your `https://` address.

Other settings in `.env` are optional and explained in the file itself.

## 3. Start finpanel

```bash
docker compose up -d
```

The first start builds finpanel's images, which takes a few minutes. Later starts take seconds.

Open `http://localhost:8080` (or your `https://` address, once HTTPS is set up). finpanel's first screen asks how you want to start:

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

## 5. Save your encryption key

The wizard shows finpanel's **encryption key** once and asks you to save it, for example in your password manager. Do it: if the key is ever lost, your backups can no longer be decrypted, and the secrets finpanel stores (the bank key, provider API keys, the Google Drive connection and two-factor secrets) become unreadable. Two-factor sign-in then stops working, recovery codes included, and you [start over with a new login](reset-login.md). See [Backups and your encryption key](backups.md#your-encryption-key).

The wizard's optional People step adds the others in your household, each with a temporary password they replace at first sign-in. You can add people later in Admin → General.

The wizard's Household step also offers **Track children's savings separately**, off unless you turn it on. You can change it later in Admin → General ([Children's savings](investments.md#childrens-savings)).

## Next steps

- [Set up HTTPS](https.md), needed for real banks.
- [Connect your banks](enable-banking.md) with Enable Banking. finpanel shows the same guide under Admin → Integrations.
- [Backups](backups.md): automatic from the first day; copy them somewhere else too, or send them to your Google Drive ([guide](google-drive.md)).
- [Investments](investments.md): record what you hold, or start from an XTB or DEGIRO export.

## Who can reach finpanel

finpanel's web port listens on `127.0.0.1` (this computer) only, so the intended way to reach it from elsewhere is a reverse proxy on the same computer, such as Caddy or Tailscale ([Set up HTTPS](https.md)).

- `FINPANEL_HTTP_PORT` changes the port (default `8080`) if another program already uses it.
- `FINPANEL_HTTP_BIND=0.0.0.0` makes the port listen on every network. Set it only when your HTTPS proxy runs on another machine, and never expose plain HTTP beyond that proxy.

## Stop, start and update

- Stop: `docker compose stop`. Start again: `docker compose up -d`.
- Update to the latest version: `git pull`, then `docker compose up -d --build`.
- Never run `docker compose down -v` on a finpanel you want to keep: `-v` deletes the database and the encryption key with it.

## Linux notes

finpanel runs the same way with Docker Engine and its Compose plugin (2.23 or later) instead of Docker Desktop; use `cp` as on macOS.

Before the first `docker compose up`, create the `backups` folder yourself and let the worker write to it. If the folder is missing, Docker creates it as root on the first start, and automatic backups can't be written there:

```bash
mkdir -p backups
echo "FINPANEL_BACKUP_GID=$(id -g)" >> .env
chmod g+rwx backups
docker compose up -d
```

[Backups](backups.md#on-linux) explains why, and what to do if Docker already created the folder. Inside WSL on Windows, the same applies to a folder on the Linux side.
