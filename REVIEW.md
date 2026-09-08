# PR review policy

Reviewers (human and Claude) check every PR against this list. A "no" on any item blocks merge.

## Security
- No secret material in code, tests, fixtures, logs, OpenAPI examples or the frontend bundle.
- New endpoints: authenticated via `current_user` unless explicitly public and justified; mutations depend on `require_csrf`.
- Inputs validated with Pydantic; no string-built SQL; no `float` for money.
- Error responses are problem details without stack traces or internal identifiers beyond `request_id`.
- Changes to auth, sessions, crypto, settings store, headers or nginx cite the relevant spec section and add or update a security test.

## Correctness
- Tests exist for the new behaviour and were written first (PR description says so).
- Migration reviewed by a human; one migration per PR; downgrade implemented.
- OpenAPI client regenerated when routes or schemas changed.

## Maintainability
- Module boundaries respected (no cross-module model imports).
- Names, i18n keys and docs updated. `CLAUDE.md` updated if a convention changed.
