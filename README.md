<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/src/assets/brand/finpanel-logo-horizontal-dark.svg">
    <img src="frontend/src/assets/brand/finpanel-logo-horizontal.svg" alt="finpanel" width="280">
  </picture>
</p>

<p align="center"><strong>Your household's money, on your own computer: bank sync, expenses, a monthly plan and net worth.</strong></p>

<p align="center">
  <a href="https://github.com/Twody7/finpanel/actions/workflows/ci.yml"><img src="https://github.com/Twody7/finpanel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

<img src="docs/images/readme/hero-home.webp" alt="finpanel's Home page: everyday money, this month's plan, a 12-month chart and the biggest categories." width="100%">

finpanel pulls your bank transactions, helps you categorise them, works out what's left to save or invest each month, and keeps your net worth in one place. It is for one household and runs entirely on a computer you control. Backend: FastAPI and PostgreSQL 16. Frontend: a React and TypeScript app served by nginx. Database, API, background worker and web server all start with one `docker compose up`.

## Built around a monthly routine

Every month I used to copy each bank transaction into a spreadsheet and categorise it, subtract the bills still to come, split what was left across savings and investments, then make the transfers by hand. Going through the transactions alone took me a couple of hours. Now rules sort most of them as they arrive, and I spend a couple of minutes on the ones they didn't catch.

finpanel follows that routine, step by step:

1. **Categorise every transaction.** Bank sync brings in each account's entries and your rules sort them. The rest wait in "To categorise", where you pick a category and can create a rule for next time.
2. **Subtract the bills still to come.** The Monthly plan starts from your everyday balances and takes off the recurring bills not yet paid, any one-off costs and a buffer.
3. **Split what remains.** It shares what's available across your savings and investment accounts, by the shares you set.
4. **Make the transfers.** You still make them in your bank's app. finpanel gives you a checklist that ticks itself off as the transfers show up in the next sync.
5. **Buy assets and record trades.** Not yet: an investments ledger with automatic prices is planned.
6. **Update net worth.** Home shows your accounts' balances, manual accounts included, and closing a month keeps its spending, income, balances and category totals. A full net-worth view with investments is planned.

If you run a similar routine every month and want it on your own computer, finpanel was built for you.

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/app/accounts.webp" alt="The Accounts tab: accounts with their roles, last sync and consent expiry.">
      <p><strong>Bank sync.</strong> Accounts with roles, last sync and consent expiry.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/app/expenses-triage.gif" alt="Picking a category, creating a rule, the entry leaving To categorise, then Undo.">
      <p><strong>Expenses triage.</strong> Pick a category, Create rule, and the entry leaves "To categorise". Undo is one click.</p>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="docs/images/app/rules.webp" alt="The Rules tab, with a rule for an exact amount and one that moves entries to the next month.">
      <p><strong>Rules.</strong> Match on text, or on text and an exact amount; shift an entry into another month.</p>
    </td>
    <td valign="top">
      <img src="docs/images/app/monthly-plan.gif" alt="Confirming the month's plan, then the transfer checklist ticking off as transfers match.">
      <p><strong>Monthly plan.</strong> Confirm the month, then watch the transfer checklist tick off as transfers arrive.</p>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="docs/images/app/home.webp" alt="Home: the key figures, with everyday money, and charts.">
      <p><strong>Home.</strong> Everyday money and the month at a glance, with charts.</p>
    </td>
    <td valign="top">
      <img src="docs/images/app/import.webp" alt="Importing a spreadsheet: mapping the sheet's columns to months.">
      <p><strong>Spreadsheet import.</strong> Bring in past years by mapping a sheet's columns.</p>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="docs/images/app/backups.webp" alt="Admin, Backups: the last and the next automatic backup.">
      <p><strong>Backups.</strong> Automatic, encrypted, with the last and next run in Admin → Backups.</p>
    </td>
    <td></td>
  </tr>
</table>

## Your data stays with you

Your financial data is stored only in finpanel's own PostgreSQL database, on the machine you run it on. There is no finpanel cloud, no finpanel account, and no telemetry, analytics or crash reporting. finpanel never sends your data anywhere except through the connections you set up yourself:

- **Enable Banking**, to reach your banks. finpanel asks it for your accounts, balances and transactions, through the application you register and requests signed with a private key that stays on your computer. You authorise each bank by signing in at the bank, in your browser.
- **Brave Search**, only if you add an API key in Admin → Integrations and open an entry's web search. finpanel sends Brave the first few words of that entry's description, with every word that holds a digit removed (card numbers, IBANs, dates, amounts, references). finpanel never logs the query.
- **The web-search link.** Without a key, the same cleaned words open a Google, DuckDuckGo or Bing search in a new tab. Your browser makes that request, not finpanel, and finpanel's pages send no referrer.

Nothing else goes out. Prices are not fetched yet: the CoinGecko and Alpha Vantage keys in Admin → Integrations are kept for the planned investments feature, and nothing calls them today. Backups are written to a folder on the same machine; where you copy them is up to you.

## Security

finpanel holds bank data, so it is built with security first. Each of these is in the code today:

- **Sign-in.** Passwords hashed with Argon2id. Optional two-factor with an authenticator app, plus recovery codes. Sign-in is rate-limited, and repeated failures lock the account for a while.
- **Sessions.** Cookies are `HttpOnly`, `Secure` and `SameSite=Strict`, with no tokens kept in the browser's storage, and every change needs a CSRF token.
- **Browser.** A strict Content Security Policy (no outside scripts, styles, fonts or connections) and security headers: HSTS, no framing, no referrer.
- **HTTPS.** In production mode finpanel won't start without an `https://` address, served by your own reverse proxy: see the [HTTPS guide](docs/guides/https.md).
- **Secrets at rest.** The bank private key, provider API keys and two-factor secrets are encrypted (AES-256-GCM) with your encryption key. The private key that signs finpanel's requests to Enable Banking never leaves your computer.
- **Bank connections.** The bank's redirect back to finpanel is checked against a single-use state token, stored only as a hash, and rate-limited.
- **Backups.** Encrypted (AES-256) and authenticated (HMAC-SHA256) with a key derived from your encryption key, so a changed file won't restore: see the [backups guide](docs/guides/backups.md).
- **Logs.** Card numbers, IBANs, passwords, tokens and keys are redacted from every log line.
- **Audit log.** Sign-ins, lockouts, two-factor and password changes and settings changes are recorded, and readable in Admin → Audit.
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
4. `docker compose up -d`, then open `http://localhost:8080`.
5. The setup wizard asks for a setup token: it is in `docker compose logs api`, under "setup token".

The [install guide](docs/guides/install.md) has every step in detail, the Linux notes and how to update.

## HTTPS

Real banks need it: Enable Banking only accepts an `https://` address for them, and finpanel in production mode requires one. The [HTTPS guide](docs/guides/https.md) covers two ways:

- [Caddy](docs/guides/https.md#caddy-on-a-server), on a server with its own domain, or on one computer with `tls internal`.
- [Tailscale](docs/guides/https.md#tailscale) (`tailscale serve`): a real `https://<machine>.<tailnet>.ts.net` with no certificates to manage. Connecting a bank works because your browser is on your tailnet.

## Connect your banks (Enable Banking)

finpanel reaches your banks through [Enable Banking](https://enablebanking.com), and you register your own free application with it: finpanel ships none, so nothing is shared between installs and nothing leaks if one is compromised. Test banks (Sandbox) and your real banks (Production) need different applications. There is no upgrade path from one to the other, so pick Production to use your own bank.

<img src="docs/images/app/eb-guide-docked.webp" alt="finpanel's Enable Banking guide open beside the Integrations page, at the step that fills in the application's details." width="100%">

Follow the [Enable Banking guide](docs/guides/enable-banking.md), or the same guide inside finpanel under **Admin → Integrations**, which shows your own addresses and certificate to copy. Bank consents last as long as each bank allows; finpanel warns 14 days before one ends, on the Accounts tab and on Home, and you renew it by signing in at your bank again.

## Backups and your encryption key

- finpanel backs up its database every day on its own, encrypted, and keeps the newest 14 (change it in Admin → Backups).
- The files go to the `backups` folder beside finpanel. Copy them somewhere else too.
- Keep your encryption key (shown once by the setup wizard) apart from the backups: without it they can't be decrypted.
- To restore, stop the api and worker (`docker compose stop api worker`), run `docker compose run --rm --build restore --replace backups/<file>.sql.enc`, then start everything again with `docker compose up -d`. `--replace` swaps the current data for the backup's; leave it out only on a new, empty install. The [backups guide](docs/guides/backups.md#restore) has the details.

The [backups guide](docs/guides/backups.md) has the details, restoring on a new machine, and the Linux notes. Lost your login? See [Start over with a new login](docs/guides/reset-login.md).

## Development

```bash
make dev                        # docker compose stack with hot reload for api + worker + db
cd frontend && pnpm dev         # Vite dev server, proxies /api to the compose api on :8000
make test                       # backend (pytest) + frontend (vitest)
make screenshots                # retake the README's, the docs' and the guide's finpanel images
make gen-docs                   # regenerate docs/guides/enable-banking.md and the legal pages
```

Commit what `make screenshots` and `make gen-docs` change: CI fails while a generated doc is out of date. See `CLAUDE.md` for architecture rules and conventions.

## Status

finpanel is in active development. Bank sync, expenses and rules, the monthly plan, Home and backups are in place.
Investments and utilities come next.

## Trademarks

Enable Banking, Alpha Vantage and CoinGecko are trademarks of their respective owners. Their logos appear in the integrations screens only to identify the services being configured; this project is not affiliated with or endorsed by them. Sources are listed in `frontend/src/features/settings/providerLogos.ts`.

## License

MIT — see [`LICENSE`](LICENSE).
