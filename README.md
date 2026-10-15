<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/src/assets/brand/finpanel-logo-horizontal-dark.svg">
    <img src="frontend/src/assets/brand/finpanel-logo-horizontal.svg" alt="finpanel" width="280">
  </picture>
</p>

<p align="center"><strong>Your household's money, on your own server: bank sync, expenses, a monthly plan and net worth.</strong></p>

<p align="center">
  <a href="https://github.com/Twody7/finpanel/actions/workflows/ci.yml"><img src="https://github.com/Twody7/finpanel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="Licence: MIT"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/hero-home-dark.webp">
  <img src="docs/images/readme/hero-home.webp" alt="finpanel's Home page: everyday money, this month's plan, a 12-month chart and the biggest categories." width="100%">
</picture>

finpanel pulls your bank transactions, helps you categorise them, works out what's left to save or invest each month, and keeps your net worth in one place. It is for one household and runs entirely on a computer you control. Backend: FastAPI and PostgreSQL 16. Frontend: a React and TypeScript app served by nginx. Database, API, background worker and web server all start with one `docker compose up`.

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

## Security

- Your data stays on your own server.
- Secrets (the bank private key, provider API keys, two-factor secrets) are encrypted at rest with your encryption key. The private key that signs finpanel's requests to Enable Banking never leaves your server.
- Two-factor sign-in with an authenticator app, plus recovery codes.
- Found a security issue? Please report it privately, not in a public issue: see [`SECURITY.md`](SECURITY.md).
- Every pull request is reviewed against [`REVIEW.md`](REVIEW.md) before merge.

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
