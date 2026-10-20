# Security policy

finpanel handles bank data, so security reports are taken seriously and handled privately.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem. Use GitHub's private
vulnerability reporting instead: on the repository page, open **Security → Report a
vulnerability**. You will get an acknowledgement within a few days, and a fix or a
mitigation plan before anything is disclosed publicly.

Include what you can: the affected version or commit, steps to reproduce, and the impact
you believe it has.

## Scope

In scope: everything in this repository — the API, the worker, the web front end, the
Docker Compose stack, the nginx configuration and the helper scripts.

Out of scope: vulnerabilities in third-party services finpanel talks to (Enable Banking, Google Drive,
price providers), and issues that require a misconfigured deployment that the docs
explicitly warns against (for example exposing the API without the bundled nginx, or
running with `FINPANEL_ENV=development` on a network-reachable host).

## What to expect from a fix

Security fixes are released as a new tagged version with a note in the release
description. Because finpanel is self-hosted, you are responsible for pulling the new
images; the `/api/v1/ready` endpoint reports the running version.

## Accepted dependency advisories

CI fails on any `high` dependency advisory (`pnpm audit --audit-level high`, `pip-audit`). An
advisory is only ignored when no fixed release exists and the vulnerable code cannot see
untrusted input. Each one is listed here and in `pnpm.auditConfig.ignoreGhsas` in
`frontend/package.json`. Remove the entry as soon as a fix ships.

| Advisory | Package | Why it is accepted | Revisit when |
|---|---|---|---|
| [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) | `braces` ≤ 3.0.3 (no fixed release) | A denial of service from deeply nested brace patterns. It is reached only through Tailwind CSS 3's build-time tooling (`chokidar`, `fast-glob`, `micromatch`), which expands the glob patterns in our own Tailwind config. It is a dev dependency, it is not in the shipped image, and it never sees user input. | `braces` publishes a fix, or the front end moves to Tailwind CSS 4. |
