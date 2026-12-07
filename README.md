<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/src/assets/brand/finpanel-logo-horizontal-dark.svg">
    <img src="frontend/src/assets/brand/finpanel-logo-horizontal.svg" alt="finpanel" width="280">
  </picture>
</p>

<p align="center"><strong>Your household's money, on your own computer: bank sync, expenses, a monthly plan and net worth.</strong></p>

<p align="center">
  <a href="https://github.com/Twody7/finpanel/actions/workflows/ci.yml"><img src="https://github.com/Twody7/finpanel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue" alt="License: PolyForm Noncommercial 1.0.0"></a>
</p>

<img src="docs/images/readme/hero-home.webp" alt="finpanel's Dashboard: everyday money, this month's plan, a 12-month chart and the biggest categories." width="100%">

finpanel pulls your bank transactions, helps you categorise them, works out what's left to save or invest each month, and keeps your net worth in one place. It is for one household and runs entirely on a computer you control. Backend: FastAPI and PostgreSQL 16. Frontend: a React and TypeScript app served by nginx. Database, API, background worker and the web front end all start with one `docker compose up`.

## Built around a monthly routine

Every month I used to copy each bank transaction into a spreadsheet and categorise it, subtract the bills still to come, split what was left across savings and investments, then make the transfers by hand. Going through the transactions alone took me a couple of hours. Now rules sort most of them as they arrive, and I spend a couple of minutes on the ones they didn't catch.

finpanel follows that routine, step by step:

1. **Categorise every transaction.** Bank sync brings in each account's entries and your rules sort them. The rest wait in "To categorise", where you pick a category and can create a rule for next time.
2. **Subtract the bills still to come.** The Monthly plan starts from your everyday balances and takes off the recurring bills not yet paid, any one-off costs and a buffer.
3. **Split what remains.** It shares what's available across your savings and investment accounts, by the shares you set.
4. **Make the transfers.** You still make them in your bank's app. finpanel gives you a checklist that ticks itself off as the transfers show up in the next sync.
5. **Buy assets and record trades.** Record each buy on the Investments page in a few seconds; prices, FX and Kraken update themselves. The [investments guide](docs/guides/investments.md) shows how.
6. **Update net worth.** Update the value of your home, car or loan when it changes, and the Net worth page adds it to your cash and investments: Total and Liquid, and how each moved since last month. Closing a month keeps its spending, income, balances and category totals, and the investments value at its end.

If you run a similar routine every month and want it on your own computer, finpanel was built for you.

## Features

### Bank sync

Connect your banks through Enable Banking and your accounts, balances and transactions arrive on their own. Each account shows its role, when it last synced and when the bank's consent expires, and one **Sync all** brings everything up to date.

![Admin → Accounts: accounts with their roles, last sync and consent expiry.](docs/images/app/accounts.webp)

### Expenses triage

Rules sort most entries as they arrive. For the rest, pick a category, and with **Create rule** the next ones like it sort themselves. The entry leaves "To categorise", and Undo is one click away.

![Picking a category, creating a rule, the entry leaving To categorise, then Undo.](docs/images/app/expenses-triage.gif)

### Rules

Match on a description's text, or on text and an exact amount when one shop needs two categories. A rule can also count an entry in another month, for bills charged late or salaries paid early.

![The Rules tab, with a rule for an exact amount and one that moves entries to the next month.](docs/images/app/rules.webp)

### Monthly plan

Once the month's incomes have landed, finpanel works out what's left after the bills still to come and splits it by your shares. Confirm the month, then watch the transfer checklist tick off as the transfers show up in your bank.

![Confirming the month's plan, then the transfer checklist ticking off as transfers match.](docs/images/app/monthly-plan.gif)

### Investments

Record a buy, a sale or a change of units with **Trade**, or with Buy and Sell on a holding: search a name, ticker or ISIN, pick the market you bought on, and enter the units. Prices for ETFs, stocks, funds and coins arrive on their own during the day, converted to your currency. The Investments page shows your holdings by kind, each with its logo, what they're worth, and how that changed over the last 30 days and since January. finpanel fetches each listing's logo once and keeps it, so your browser never asks anyone else (Admin can turn this off). Cash left at a broker is a balance like any other, kept in Admin → Accounts, and counts in Cash available. Each holding keeps its entries in **History**, where a delete can be undone.

Already investing with XTB or DEGIRO? **Import** brings in your positions, their trades and the cash once, from the broker's export, after a review where you check each line; importing a newer export later adds only the new trades, and recognises the ones you recorded with Trade. The [investments guide](docs/guides/investments.md) covers trades, prices and the import.

Hold coins at Kraken? Connect it in **Admin → Integrations → Kraken** with a read-only key (only **Funds › Query** ticked: it can't trade or withdraw), and your coins and the cash there sync on their own every six hours, or with **Sync all**. The key is stored encrypted and never shown again. The [Kraken guide](docs/guides/kraken.md) shows how to make the key.

![The Investments page: what the holdings are worth and how that changed, the split by kind, and every holding grouped by kind.](docs/images/app/investments.webp)

### Children's savings

Keep what you put aside for your children apart from your own. Turn it on in Admin → General, or when you set finpanel up, and each child gets a tab on the **Children** page: their holdings, what they're worth and how that changed, their recent activity and the accounts in their name. A buy can be split between you and a child, and an account can belong to a child. None of it counts in your own totals. See [Children's savings](docs/guides/investments.md#childrens-savings).

### Net worth

Two figures, side by side: **Liquid**, your cash, your investments and anything you've marked as quick to sell, and **Total**, Liquid plus everything else you own, minus your debts. Each shows how it changed since the last month end and since 31 December, and a chart follows both at every month end. Add what no bank tracks, like a home, a car or a loan, under **Assets and debts**, then **Update value** when it changes. Amounts in another currency are converted at the European Central Bank's rate; one with no rate is left out and named. See [Net worth](docs/guides/investments.md#net-worth).

### Utilities

Mark an expense category as a utility in Admin → Categories, give it a unit (kWh, m³, litres, anything), and type in each month's consumption from the bill. What you paid comes from Expenses, so the page shows the price per unit, and how both changed against last month, the same month last year and the average. Bring in this year's and last year's workbooks with Import. See the [utilities guide](docs/guides/utilities.md).

### Dashboard

Your net worth, your cash, your everyday money, your investments and the month's spending and income at a glance, with the last twelve months charted.

![The Dashboard: the key figures, with everyday money, and charts.](docs/images/app/home.webp)

### Spreadsheet import

With **Import** in Expenses, bring in the year you tracked in a spreadsheet by mapping its columns to months, so your history starts in January.

![Importing a spreadsheet: mapping the sheet's columns to months.](docs/images/app/import.webp)

### Backups

Automatic, encrypted backups on a schedule you choose, with **Back up now** for one straight away. Admin → Backups shows the last and the next run.

![Admin, Backups: the last and the next backup, Back up now, and the automatic backup schedule.](docs/images/app/backups.webp)

### Google Drive backups and restore

Connect your own Google Drive once and every backup is also copied to a folder there, encrypted with your key before it leaves, so losing this computer doesn't lose your data. finpanel sees only the files it put in that folder. If Google can't be reached it tries again, and the notification bell tells you when a backup didn't arrive. To go back, **Restore from a backup** in Admin → Backups, or on a fresh install's first screen, takes the backup's two files and your encryption key.

![Admin, Backups: the Google Drive card with the last backup sent to Drive and how many are kept there, beside the Restore from a backup card.](docs/images/app/drive-backups.webp)

Setting Drive up takes about ten minutes: follow the [Google Drive guide](docs/guides/google-drive.md), or the same guide inside finpanel under **Admin → Integrations**.

## Your data stays with you

Your financial data is stored only in finpanel's own PostgreSQL database, on the machine you run it on, and, if you connect Google Drive, in encrypted backups there. There is no finpanel cloud, no finpanel account, and no telemetry, analytics or crash reporting. finpanel never sends your data anywhere except through the connections you set up yourself:

- **Enable Banking**, to reach your banks. finpanel asks it for your accounts, balances and transactions, through the application you register and requests signed with a private key that stays on your computer. You authorise each bank by signing in at the bank, in your browser. While you list banks, connect, reconnect or remove one, finpanel passes your browser's IP address and user agent to Enable Banking, which forwards them to the bank, as some banks require.
- **Brave Search**, only if you add an API key in Admin → Integrations and open an entry's web search. finpanel sends Brave the first few words of the other party's name on that entry (else of its description), with every word that holds a digit removed (card numbers, IBANs, dates, amounts, references). finpanel never logs the query.
- **Google Drive**, only if you connect it in Admin → Integrations, through a client ID and secret you create in your own Google Cloud project. finpanel talks to `oauth2.googleapis.com` (to connect, to renew its access and, when you disconnect, to give that access back) and to `www.googleapis.com` (to read your Google account's email address, create its folder, upload each backup's `.sql.enc` and `.hmac`, and list and delete its own older backups). Google receives the backup files already encrypted with your key, and their names; finpanel sees only the files it created.
- **Price sources**, for your investments: Yahoo Finance, CoinGecko and, if you add a key in Admin → Integrations, Alpha Vantage. finpanel asks them for the prices of the listings you pick or hold, by their tickers. A search in Trade sends Yahoo Finance and CoinGecko what you type. So does Change market on a holding, whose search starts from the holding's ISIN or name and sends it as soon as the dialog opens. Either then sends Yahoo Finance each result's ticker to look up its currency. Importing a broker's statement may send Yahoo Finance each held line's ISIN, ticker and name to find its listing, then each result's ticker to look up its currency, unless you already have that listing; a search you type in the import's review goes to Yahoo Finance only, and nothing from an import goes to CoinGecko. A coin held at Kraken that finpanel doesn't know yet sends CoinGecko its code, to find which coin it is. It reads the European Central Bank's public exchange-rate files. None of them receives your units, amounts or accounts.
- **Kraken**, only if you connect it in Admin → Integrations, with a read-only key you create on Kraken (Funds › Query only). At each sync finpanel sends Kraken one request for your balances, signed with that key, and stores the balances it gets back. The key can't trade or withdraw.
- **Logos**, on unless you turn them off in Admin → Integrations → Price providers. finpanel fetches each listing's logo once and keeps it: from CoinGecko for a coin, by its CoinGecko id, and from Financial Modeling Prep for a stock, ETF or fund, by its ticker. Neither receives anything else, and your browser never contacts either: finpanel serves the logos itself.
- **Sectors**, on unless you turn them off in Admin → Integrations → Price providers. About once a month, and when you add a listing, finpanel asks Yahoo Finance which sector each stock, ETF or fund you hold is in, by its ticker, after collecting a session cookie from Yahoo for that purpose. Coins are never asked about. Yahoo Finance receives nothing else.
- **The web-search link.** Without a key, the same cleaned words open a Google, DuckDuckGo or Bing search in a new tab. Your browser makes that request, not finpanel, and finpanel's pages send no referrer.

Nothing else goes out. Backups are written to a folder on the same machine, and to Google Drive only if you connect it.

## Security

finpanel holds bank data, so it is built with security first. Each of these is in the code today:

- **Sign-in.** Passwords hashed with Argon2id. Everyone in the household signs in with their own password. Two-factor with an authenticator app is required, plus recovery codes. Sign-in is rate-limited, and repeated failures lock the account for a while.
- **Sessions.** Cookies are `HttpOnly`, `Secure` and `SameSite=Strict`, with no tokens kept in the browser's storage, and every change needs a CSRF token.
- **Browser.** A strict Content Security Policy (no outside scripts, styles, fonts or connections) and security headers: HSTS, no framing, no referrer.
- **HTTPS.** In production mode finpanel won't start without an `https://` address, served by your own reverse proxy: see the [HTTPS guide](docs/guides/https.md).
- **Secrets at rest.** The bank private key, provider API keys, the Kraken key and its private key, Google Drive's client secret and connection, and two-factor secrets are encrypted (AES-256-GCM) with your encryption key. The private key that signs finpanel's requests to Enable Banking never leaves your computer.
- **Bank connections.** The bank's redirect back to finpanel is checked against a single-use state token, stored only as a hash, and rate-limited.
- **Backups.** Encrypted (AES-256) and authenticated (HMAC-SHA256) with a key derived from your encryption key, so a changed file won't restore, and the copies in Google Drive are the same encrypted files. finpanel's Google Drive access reaches only the files it creates (`drive.file`). A restore from the browser needs your password (or the setup token on a fresh install), checks the files before it touches your data, and first saves a safety copy of the data it replaces: see the [backups guide](docs/guides/backups.md).
- **Logs.** Card numbers, IBANs, passwords, tokens and keys are redacted from every log line.
- **Audit log.** Sign-ins, lockouts, two-factor and password changes and settings changes are recorded with the person who made them, and readable in Admin → Audit.
- **The code.** CI scans for leaked secrets (gitleaks), audits the Python and JavaScript dependencies (pip-audit, pnpm audit) and scans the Docker images (Trivy). Every pull request is reviewed against [`REVIEW.md`](REVIEW.md) before merge.

It is self-hosted, so its safety also rests on you: keep the host and the Docker images up to date, and keep your encryption key safe and apart from the backups.

Found a security issue? Please report it privately, not in a public issue: see [`SECURITY.md`](SECURITY.md).

## No AI (for now)

finpanel has no AI features today, and no AI model sees your data. Entries are sorted by rules you write yourself, which you can read and edit on the Rules tab, and any entry can be re-sorted by hand.

## Quick start (macOS and Windows)

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and [Git](https://git-scm.com/downloads). Then, in Terminal or PowerShell:

1. `git clone https://github.com/Twody7/finpanel.git`, then `cd finpanel`.
2. Copy the settings: `cp .env.example .env` on macOS, `Copy-Item .env.example .env` in PowerShell.
3. In `.env`, set `POSTGRES_PASSWORD` (letters and digits). To try it on this computer before setting up HTTPS, also set `FINPANEL_ENV=development` and `FINPANEL_PUBLIC_URL=http://localhost:8080`.
4. `docker compose up -d`, then open exactly `http://localhost:8080` (sign-in over plain `http://` works at `localhost` only).
5. The first screen asks how you want to start: **Set up a new finpanel**, or **Restore from a backup** to bring back one you had. Both ask for a setup token: it is in `docker compose logs api`, under "setup token".

The [install guide](docs/guides/install.md) has every step in detail, the Linux notes, how to update and [troubleshooting](docs/guides/install.md#troubleshooting). Once a bank is connected, [Your first month](docs/guides/install.md#your-first-month) sets finpanel up for your routine.

## HTTPS

Real banks need it: Enable Banking only accepts an `https://` address for them, and finpanel in production mode requires one. The [HTTPS guide](docs/guides/https.md) covers two ways:

- [Caddy](docs/guides/https.md#caddy-with-a-domain-name), on a machine with its own domain name, or on one computer with `tls internal`.
- [Tailscale](docs/guides/https.md#tailscale) (`tailscale serve`): a real `https://<machine>.<tailnet>.ts.net` with no certificates to manage. Connecting a bank works because your browser is on your tailnet.

## Connect your banks (Enable Banking)

finpanel reaches your banks through [Enable Banking](https://enablebanking.com), and you register your own free application with it: finpanel ships none, so nothing is shared between installs and nothing leaks if one is compromised. Test banks (Sandbox) and your real banks (Production) need different applications. There is no upgrade path from one to the other, so pick Production to use your own bank.

<img src="docs/images/app/eb-guide-docked.webp" alt="finpanel's Enable Banking guide open beside the Integrations page, at the step that fills in the application's details." width="100%">

Follow the [Enable Banking guide](docs/guides/enable-banking.md), or the same guide inside finpanel under **Admin → Integrations**, which shows your own addresses and certificate to copy. Bank consents last as long as each bank allows; finpanel warns 14 days before one ends, in Admin → Accounts and on the Dashboard, and you renew it by signing in at your bank again.

## Backups and your encryption key

- finpanel backs up its database every day on its own, encrypted, and keeps the newest 14 (change it in Admin → Backups). Each backup holds all of finpanel's data, investments and children's savings included.
- The files go to the `backups` folder inside the `finpanel` folder. Copy them somewhere else too.
- Connect Google Drive (Admin → Integrations, [guide](docs/guides/google-drive.md)) to keep the newest backups off this machine as well; 2 by default.
- Keep your encryption key (shown once by the setup wizard) apart from the backups: without it they can't be decrypted.
- To restore, use **Admin → Backups → Restore from a backup**, or **Restore from a backup** on a fresh install's first screen; the command line works too: stop the api and worker (`docker compose stop api worker`), run `docker compose run --rm --build restore --replace backups/<file>.sql.enc`, then start everything again with `docker compose up -d`. `--replace` swaps the current data for the backup's; every finpanel that has started once needs it, a new install included. The [backups guide](docs/guides/backups.md#restore) has the details.

The [backups guide](docs/guides/backups.md) has the details, restoring on a new machine, and the Linux notes. Lost your login? See [Start over with a new login](docs/guides/reset-login.md).

## Development

```bash
make dev                        # docker compose stack with hot reload for api + worker + db
cd frontend && pnpm dev         # Vite dev server, proxies /api to the compose api on :8000
make test                       # backend (pytest) + frontend (vitest)
make screenshots                # retake the README's, the docs' and the guide's finpanel images
make gen-docs                   # regenerate the Enable Banking and Google Drive guides and the legal pages
```

Commit what `make screenshots` and `make gen-docs` change: CI fails while a generated doc is out of date. See `CLAUDE.md` for architecture rules and conventions.

## Status

finpanel is in active development. Bank sync, expenses and rules, the monthly plan, utilities, investments (with children's savings, a one-time import from XTB or DEGIRO, and Kraken synced with a read-only key), the Dashboard, and backups (on this computer and in your Google Drive, restorable from the browser) are in place.

## Trademarks

Enable Banking, Yahoo Finance, Alpha Vantage, CoinGecko, Financial Modeling Prep, XTB, DEGIRO, Kraken, Google Drive and Google Cloud are trademarks of their respective owners. Their names, and the Enable Banking, Alpha Vantage, CoinGecko and Google Drive logos, appear in the integrations screens only to identify the services being configured, Yahoo Finance's name only to say where prices and sectors come from, XTB's and DEGIRO's names only to say whose exports finpanel reads, and Kraken's name only to say which exchange finpanel connects to. The logos of the listings you hold are their owners', fetched from CoinGecko and Financial Modeling Prep only to show beside your holdings. This project is not affiliated with or endorsed by them. The sources of the integrations screens' logos are listed in `frontend/src/features/settings/providerLogos.ts`.

## License

finpanel is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for personal and other noncommercial use; commercial use needs the maintainer's permission. Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
