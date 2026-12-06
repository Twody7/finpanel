# Start over with a new login

Lost your phone? On the sign-in page, enter one of your recovery codes instead of the 6-digit code. Each works once; after signing in, set up your authenticator app again with **Set up again** in Admin → Security.

Each person in your household signs in with their own login. There is no "create account" on the sign-in page: anyone who could reach it could otherwise claim your data. People are added in Admin → General, by someone already signed in.

If you lost your phone but another person in the household can still sign in, ask them to use **Reset sign-in** on your line in the Household card (Admin → General). It is gentler: it gives you a new temporary password and keeps everyone else. Use the command below when nobody can sign in.

To replace every login without losing anything else, run this from the `finpanel` folder:

```bash
docker compose exec api python -m finpanel.cli reset-account
```

It asks you to confirm (add `--yes` to skip the question), then:

- deletes every person's login and two-factor setup;
- keeps the household, its settings, categories and every other record;
- prints a fresh setup token, and asks you to restart the api: `docker compose restart api`.

Then open `/setup` on your finpanel's address, choose **Set up a new finpanel** (or **Restore from a backup** to bring back a backup instead), and create the new login with that token, then set up its two-factor authentication. finpanel opens on the Dashboard, with everything as you left it: add the others again from the People section of the Household card in Admin → General. The reset is recorded in the audit log.
