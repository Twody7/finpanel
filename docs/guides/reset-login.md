# Start over with a new login

finpanel has one login, and it is meant to be the only one. There is no "create account" on the sign-in page: anyone who could reach it could otherwise claim your data.

To replace the login without losing anything else, run this from the `finpanel` folder:

```bash
docker compose exec api python -m finpanel.cli reset-account
```

It asks you to confirm (add `--yes` to skip the question), then:

- deletes the login and its two-factor setup;
- keeps the household, its settings, categories and every other record;
- prints a fresh setup token, and asks you to restart the api: `docker compose restart api`.

Then open `/setup` on your finpanel's address, choose **Set up a new finpanel** (or **Restore from a backup** to bring back a backup instead), and create the new login with that token. The reset is recorded in the audit log.
