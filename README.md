<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/src/assets/brand/finpanel-logo-horizontal-dark.svg">
    <img src="frontend/src/assets/brand/finpanel-logo-horizontal.svg" alt="finpanel" width="280">
  </picture>
</p>

<p align="center"><strong>Your household's money, on your own computer: bank sync, expenses, a monthly plan, investments and net worth.</strong></p>

<p align="center">
  <a href="https://github.com/Twody7/finpanel/actions/workflows/ci.yml"><img src="https://github.com/Twody7/finpanel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue" alt="License: PolyForm Noncommercial 1.0.0"></a>
</p>

<img src="docs/images/readme/hero-home.webp" alt="finpanel's Dashboard: everyday money, liquid and total net worth, cash and investments, this month's spending and income, the last 12 months and a tracker." width="100%">

finpanel brings in your bank transactions, sorts them with rules you write, works out what's left to save or invest each month, and keeps your investments and net worth in one place. It is for one household and runs on a computer you control, with one `docker compose up`.

- **Your data stays on your machine.** There is no finpanel cloud, no account with us and no telemetry. It talks only to the services you connect. [More](#your-data-stays-with-you)
- **Security comes first.** Two-factor sign-in for everyone, encrypted secrets and backups, a strict browser policy. [More](#security)
- **No AI, for now.** Rules you can read sort your entries. No model sees your data. [More](#no-ai-for-now)

## Built around a monthly routine

Every month I used to go through each bank transaction in a spreadsheet, subtract the bills still to come, split what was left across savings and investments, and make the transfers by hand. The transactions alone took me a couple of hours. Now rules sort most of them as they arrive, and I spend a couple of minutes on the rest.

finpanel follows that routine:

1. **Categorise.** Bank sync brings in every entry and your rules sort them. The rest wait in "To categorise", where one click picks a category and can make a rule for next time.
2. **Subtract the bills to come.** The Monthly plan starts from your everyday balances and takes off the recurring bills not yet paid, any one-off costs and a buffer.
3. **Split what remains** across your savings and investment accounts, by the shares you set.
4. **Make the transfers** in your bank's app. finpanel's checklist ticks each one off as it shows up in the next sync.
5. **Record your buys** on the Investments page. Prices, exchange rates and Kraken update themselves.
6. **Close the month.** finpanel keeps its spending, income, balances and investments value, and your net worth follows at every month end.

If you run a routine like this, finpanel was built for you.

## A tour of finpanel

All the images below come from an invented household.

### Dashboard

Your everyday money, net worth, cash and investments, the month's spending and income, the last twelve months, your trackers and spending by category, on one page.

![The Dashboard: the key figures, the last 12 months, a tracker and spending by category.](docs/images/app/home.webp)

### Expenses

Rules sort most entries as they arrive. For the rest, pick a category; with **Create rule**, the next ones like it sort themselves. Undo is one click away. Click any entry to see all of it, and add cash payments or anything the bank doesn't show by hand.

![Picking a category, creating a rule, the entry leaving To categorise, then Undo.](docs/images/app/expenses-triage.gif)

### Rules

A rule matches a description's text, or text and an exact amount when one shop needs two categories. It can also count an entry in another month, for a bill charged late or a salary paid early.

![The Rules tab: a rule for an exact amount, and one that counts the salary in the next month.](docs/images/app/rules.webp)

### Spreadsheet import

With **Import** in Expenses, bring in the year you kept in a spreadsheet by mapping its columns to months, so your history starts in January.

![Importing a spreadsheet: mapping the sheet's columns to months.](docs/images/app/import.webp)

### Monthly plan

Once the month's income has landed, finpanel works out what's left after the bills still to come and splits it by your shares. Confirm the plan, then watch the transfer checklist tick off as the transfers arrive.

![Confirming the month's plan, then the transfer checklist ticking off a transfer that arrived.](docs/images/app/monthly-plan.gif)

### Investments

Record a buy or a sale with **Trade**, or with Buy and Sell on a holding: search a name, ticker or ISIN, pick the market, enter the units. ETFs, stocks, funds and coins are priced on their own and converted to your currency. The page shows what your holdings are worth, how that changed over the last 30 days and since January, and the split by kind, by sector and by holding, each holding with its logo. finpanel fetches each logo once and keeps it, so your browser never asks anyone else.

- **Start from your broker.** Import positions and trades once from an XTB or DEGIRO export, after a review of each line.
- **Kraken.** Connect a read-only key and your coins and cash there sync every six hours. The key can't trade or withdraw. See the [Kraken guide](docs/guides/kraken.md).
- **Crypto wallets.** A wallet account holds coins only, never cash.
- **Children's savings.** Turn it on in Admin → General and each child gets a tab on the Children page, kept out of your own totals.

The [investments guide](docs/guides/investments.md) covers trades, prices, the imports and children's savings.

![Investments: worth today, the last 30 days and since January, the split by kind, sector and holding, and the holdings with their logos.](docs/images/app/investments.webp)

### Net worth

Two figures side by side: **Liquid** (your cash, your investments and anything quick to sell) and **Total** (everything you own, minus your debts). Each shows how it moved since last month and since 31 December, and the chart follows both at every month end. Add what no bank tracks, like a home, a car or a loan, under **Assets and debts**, and update its value when it changes. See [Net worth](docs/guides/investments.md#net-worth).

![Net worth: Total and Liquid with their changes, the history chart, the split, and a car, gold coins and a car loan.](docs/images/app/net-worth.webp)

### Utilities

Mark an expense category as a utility, give it a unit (kWh, m³, litres) and type in each month's reading from the bill. What you paid comes from Expenses, so finpanel shows the price per unit and how use and price moved against last month, last year and the average. See the [utilities guide](docs/guides/utilities.md).

![Utilities: November's electricity use and price per kWh with their changes, a chart of this year against last, and the year by month.](docs/images/app/utilities.webp)

### Trackers

Follow a project apart from your living costs: a build, a side business, a wedding. Add a tracker in **Admin → Trackers**, give it categories and, if you like, accounts of its own. Follow it **Over time** (a chart by month, totals by year) or by its **Total so far** (one running total and where it went), where entries added by hand can go without a date.

![A tracker followed by its total so far: what the garden studio cost, by category, and its entries.](docs/images/app/tracker.webp)

### Bank sync

Connect your banks through Enable Banking, and accounts, balances and transactions arrive on their own. Each account shows its role, its last sync and when the bank's consent ends. **Sync all** brings everything up to date. Several people can share one finpanel: add them in **Admin → General → People**, each with their own password and two-factor sign-in.

![Admin → Accounts: the bank's accounts with their roles, last sync and consent, and manual accounts.](docs/images/app/accounts.webp)

finpanel ships no Enable Banking application: you register your own, free, so nothing is shared between installs. The [Enable Banking guide](docs/guides/enable-banking.md), also inside finpanel under **Admin → Integrations**, walks you through it with your own addresses to copy.

<img src="docs/images/app/eb-guide-docked.webp" alt="finpanel's Enable Banking guide open beside the Integrations page, at the step that fills in the application's details." width="100%">

### Backups

finpanel backs itself up every day, encrypted, and keeps the newest 14. **Back up now** takes one straight away.

![Admin → Backups: the last and the next backup, Back up now, and the schedule.](docs/images/app/backups.webp)

Connect your own Google Drive and each backup is also copied there, encrypted before it leaves. To go back, **Restore from a backup** takes the backup's two files and your encryption key, from Admin → Backups or on a fresh install's first screen. See the [backups guide](docs/guides/backups.md) and the [Google Drive guide](docs/guides/google-drive.md).

![Admin → Backups: Google Drive connected with the last backup sent, beside Restore from a backup.](docs/images/app/drive-backups.webp)

### Guided tours

A short welcome tour shows a new person around, and each page has its own tour the first time it's opened. **Show me around** plays it again.

![The welcome tour: Start, then the Dashboard, Expenses, Monthly plan, Investments and Net worth entries in turn.](docs/images/app/welcome-tour.gif)

## Your data stays with you

Your financial data lives only in finpanel's database, on the machine you run it on, and in encrypted backups in your Google Drive if you connect it. There is no finpanel cloud, no finpanel account, and no telemetry, analytics or crash reporting. finpanel sends data only to the services you set up:

- **Enable Banking**, to reach your banks, through the application you register. You authorise each bank by signing in at the bank. While you connect, reconnect or remove a bank, finpanel passes your browser's IP address and user agent on, as some banks require.
- **Price sources**: Yahoo Finance, CoinGecko and, with your key, Alpha Vantage. They get the tickers of what you hold and the searches you type, never your units, amounts or accounts. finpanel also asks Yahoo Finance for your holdings' sectors, and fetches logos from CoinGecko and Financial Modeling Prep by ticker (both can be turned off). Exchange rates come from the European Central Bank's public files.
- **Kraken**, if you connect it: one signed request for your balances at each sync, with a read-only key.
- **Google Drive**, if you connect it, with a client ID and secret from your own Google Cloud project. Google receives only backups already encrypted with your key, and finpanel sees only the files it created.
- **Brave Search**, only if you add a key and open an entry's web search: the first words of the other party's name, with every word holding a digit removed. Without a key, the web-search link opens a search in your own browser.

The [privacy policy](docs/legal/privacy.md) lists exactly what each one receives. Nothing else goes out.

## Security

finpanel holds bank data, so it is built security first. All of this is in the code today:

- **Sign-in.** Everyone has their own password (hashed with Argon2id) and two-factor sign-in with an authenticator app, plus recovery codes. Sign-in is rate-limited, and repeated failures lock the account for a while.
- **Sessions.** `HttpOnly`, `Secure`, `SameSite=Strict` cookies, no tokens in the browser's storage, and a CSRF token on every change.
- **Browser.** A strict Content Security Policy (no outside scripts, styles, fonts or connections), HSTS, no framing, no referrer.
- **HTTPS.** In production finpanel won't start without an `https://` address: see the [HTTPS guide](docs/guides/https.md).
- **Secrets at rest.** Bank keys, provider API keys, the Kraken key, Google Drive's connection and two-factor secrets are encrypted (AES-256-GCM) with your encryption key.
- **Database.** finpanel logs in to PostgreSQL with its own limited account, never the administrator.
- **Backups.** Encrypted (AES-256) and authenticated (HMAC-SHA256), so a changed file won't restore. A restore checks the files first and saves a safety copy of the data it replaces.
- **Logs.** Card numbers, IBANs, passwords, tokens and keys are redacted from every log line. Sign-ins, two-factor and settings changes are recorded in Admin → Audit.
- **The code.** CI scans for leaked secrets (gitleaks), audits the Python and JavaScript dependencies (pip-audit, pnpm audit) and scans the Docker images (Trivy). Every pull request is reviewed against [`REVIEW.md`](REVIEW.md).

It is self-hosted, so its safety also rests on you: keep the host and finpanel up to date, and keep your encryption key safe and apart from the backups. Found a security issue? Report it privately: see [`SECURITY.md`](SECURITY.md).

## No AI (for now)

finpanel has no AI features, and no AI model sees your data. Your entries are sorted by rules you write, which you can read and edit on the Rules tab, and any entry can be re-sorted by hand.

## Quick start

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and [Git](https://git-scm.com/downloads). In Terminal (or PowerShell, with `Copy-Item` for `cp`):

```bash
git clone https://github.com/Twody7/finpanel.git
cd finpanel
cp .env.example .env              # then set POSTGRES_PASSWORD; to try it locally, also
                                  # FINPANEL_ENV=development and FINPANEL_PUBLIC_URL=http://localhost:8080
docker compose up -d
docker compose logs api | grep -A2 "setup token"
```

Open `http://localhost:8080`, paste the setup token, and choose **Set up a new finpanel** or **Restore from a backup**. The [install guide](docs/guides/install.md) has every step, Linux notes, updating and troubleshooting, and [Your first month](docs/guides/install.md#your-first-month) sets finpanel up for your routine. Real banks need HTTPS: see the [HTTPS guide](docs/guides/https.md).

## Guides

- [Install finpanel](docs/guides/install.md): download, settings, first start, the setup wizard, updates and troubleshooting.
- [Set up HTTPS](docs/guides/https.md): Caddy or Tailscale in front of finpanel, which real banks need.
- [Set up Enable Banking](docs/guides/enable-banking.md): register your own application and connect your banks.
- [Backups and your encryption key](docs/guides/backups.md): automatic backups, restoring, and moving to a new machine.
- [Set up Google Drive](docs/guides/google-drive.md): copy each backup to your own Drive.
- [Investments](docs/guides/investments.md): trades, prices, broker imports, children's savings and net worth.
- [Kraken](docs/guides/kraken.md): make a read-only key and connect it.
- [Utilities](docs/guides/utilities.md): readings, what you paid, and importing a year's workbook.
- [Start over with a new login](docs/guides/reset-login.md): recovery codes, a locked account, and starting over.

## Development

```bash
make dev                        # docker compose stack with hot reload for api + worker + db
cd frontend && pnpm dev         # Vite dev server, proxies /api to the compose api on :8000
make test                       # backend (pytest) + frontend (vitest)
make lint && make typecheck     # ruff, mypy, eslint, prettier and tsc
make screenshots                # retake the README's and the guides' images on a throwaway demo stack
make gen-docs                   # regenerate the Enable Banking and Google Drive guides and the legal pages
```

Commit what `make screenshots` and `make gen-docs` change. [`CLAUDE.md`](CLAUDE.md) holds the architecture rules and conventions.

## Contributing

Fixes, features and better docs are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers how to send a change, the checks it must pass and the contribution terms. The maintainer reviews and approves every pull request before it is merged.

## Trademarks

Enable Banking, Yahoo Finance, Alpha Vantage, CoinGecko, Financial Modeling Prep, XTB, DEGIRO, Kraken, Brave, Google Drive and Google Cloud are trademarks of their respective owners. Their names, and the Enable Banking, Alpha Vantage, CoinGecko and Google Drive logos, appear in the integrations screens only to identify the services being configured, Yahoo Finance's name only to say where prices and sectors come from, XTB's and DEGIRO's names only to say whose exports finpanel reads, and Kraken's name only to say which exchange finpanel connects to. The logos of the listings you hold are their owners', fetched from CoinGecko and Financial Modeling Prep only to show beside your holdings. This project is not affiliated with or endorsed by them. The sources of the integrations screens' logos are listed in `frontend/src/features/settings/providerLogos.ts`.

## License

finpanel is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for personal and other noncommercial use; commercial use needs the maintainer's permission.
