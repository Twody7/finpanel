# Contributing to finpanel

Fixes, new features and better docs are welcome. This page says how to send them and on what terms.

finpanel is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share it for personal and other noncommercial use. Commercial use needs the maintainer's permission.

## How to contribute

1. **Open an issue** for a bug or an idea, or go straight to a pull request for a small fix. For a larger change, an issue first saves you work if it isn't a fit.
2. **Fork the repository** and work on a branch in your fork.
3. **Keep one change per pull request.** A fix and a feature are two pull requests.
4. **Follow [CLAUDE.md](CLAUDE.md).** It holds the project's architecture, security and testing rules. In short:
   - Write the failing test first.
   - Run `make lint`, `make typecheck` and `make test` before you open the pull request. They must pass.
   - For a change to what people see or do in the app, also run `./scripts/e2e.sh`, and check the screen in a browser from phone width up.
   - After changing a route or a schema, run `make gen-client` and commit both generated files.
   - After changing a guide's or a policy's source text, run `make gen-docs`.
   - Write commits as plain conventional commits: `type(scope): summary`.
5. **No personal data.** Use invented values only in code, tests, fixtures and screenshots: no real names, accounts, amounts, merchants or labels.

## Review

Every pull request is reviewed and merged by the maintainer, [Twody7](https://github.com/Twody7). Nothing is merged without their approval. They may ask for changes, or decline a change that doesn't fit the project.

## Contribution terms

By submitting a contribution (code, docs, images or anything else), you agree that:

- it is licensed under the project's license, the [PolyForm Noncommercial License 1.0.0](LICENSE);
- you grant Twody7 the right to use, change and relicense it, including under other terms (for example, a commercial license);
- you have the right to submit it: it is your own work, or you are allowed to contribute it on these terms.

## Security problems

Don't open a public issue for a security problem. Report it privately through GitHub's private vulnerability reporting (**Security → Report a vulnerability** on the repository page). [SECURITY.md](SECURITY.md) has the details.
