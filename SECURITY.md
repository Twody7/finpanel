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

Out of scope: vulnerabilities in third-party services finpanel talks to (Enable Banking,
price providers), and issues that require a misconfigured deployment that the README
explicitly warns against (for example exposing the API without the bundled nginx, or
running with `FINPANEL_ENV=development` on a network-reachable host).

## What to expect from a fix

Security fixes are released as a new tagged version with a note in the release
description. Because finpanel is self-hosted, you are responsible for pulling the new
images; the `/api/v1/ready` endpoint reports the running version.
