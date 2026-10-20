---
name: security-review
description: Use when changing anything under backend/src/finpanel/modules/auth, modules/settings, core/security.py, core/crypto.py, core/deps.py, or deploy/nginx — runs the finpanel security checklist before the change is considered done.
---

# finpanel security review

Before finishing a change in a sensitive area, verify each item and state the evidence:

1. **Authentication**: which dependency protects each touched route? Public routes are only `/health`, `/ready`, `/setup/status`, `/setup/bootstrap`, `/setup/restore`, `/auth/login`, `/auth/totp`, `/banking/callback`.
2. **CSRF**: every non-GET route depends on `require_csrf`. Run `grep -rn "@router.\(post\|put\|patch\|delete\)" backend/src` and confirm.
3. **Secrets**: no new plaintext storage. New settings use `is_secret=True` where applicable. `grep -rn "get_secret_value\|value_encrypted" ` shows only service/crypto code.
4. **Logging**: no `log.*(body)` or f-strings with credentials. Redaction tests still pass.
5. **Cookies and headers**: `set_cookie` calls keep `httponly=True, secure=True, samesite="strict"`. Header tests pass.
6. **Timing and enumeration**: login paths do the same work for unknown users and locked users.
7. **Rate limits**: new unauthenticated routes are covered by a `RateLimitMiddleware` rule. `/setup/restore` has its own 5-per-hour rule per IP (`main.py`), counted before its `X-Setup-Token` header is checked; `/backup/restore` allows 5 an hour per signed-in person, counted once its session and CSRF pass (`backup/guard.py`). Both are checked before their body is read.
8. **Tests**: add a test that fails without the security property.
9. **Migration**: audit_log rules and `prune_audit_log` function intact.

Report: a list of the nine items with ✅/❌ and one line of evidence each.
