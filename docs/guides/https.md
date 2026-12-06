# Set up HTTPS

Real banks need HTTPS. Enable Banking accepts only an `https://` redirect URL for a real-bank (Production) application, and finpanel in production mode doesn't start with a `FINPANEL_PUBLIC_URL` that isn't `https://`.

finpanel doesn't handle certificates itself. You put a reverse proxy in front of it, which serves `https://` and passes requests to finpanel's web port (`127.0.0.1:8080`). If you changed `FINPANEL_HTTP_PORT`, use your port wherever this guide says 8080. Pick one:

- [Caddy with a domain name](#caddy-with-a-domain-name): a machine with its own domain name, reachable from wherever you are. Caddy gets and renews a real certificate.
- [Caddy on one computer](#caddy-on-one-computer): finpanel only on the computer it runs on, with Caddy's own certificate. Nothing is exposed to the network.
- [Tailscale](#tailscale): a real `https://<machine>.<tailnet>.ts.net` address on your private Tailscale network, with no certificates to manage.

Whichever you pick, finish with [Your address and the redirect URL](#your-address-and-the-redirect-url).

## Caddy with a domain name

Install [Caddy](https://caddyserver.com) on the same machine as finpanel: `brew install caddy` on macOS, or [Caddy's install page](https://caddyserver.com/docs/install) for Linux and Windows (its Linux packages run Caddy as a service that starts with the machine). With a domain name pointing at the machine, the whole `Caddyfile` is:

```
finpanel.example.com {
    reverse_proxy localhost:8080
}
```

Caddy obtains and renews the certificate on its own. Any other reverse proxy that forwards `X-Forwarded-For` works as well.

Then, in `.env`:

```
FINPANEL_PUBLIC_URL=https://finpanel.example.com
```

and tell finpanel the proxy's address, as in [Trust your proxy](#trust-your-proxy).

## Caddy on one computer

To use real banks on the computer finpanel runs on, give finpanel a local `https://` address with Caddy's own certificate authority. Nothing is exposed to the network. Install [Caddy](https://caddyserver.com/docs/install) (`brew install caddy` on macOS), save this as `Caddyfile` and run `caddy run` in the same folder (`caddy start` runs it in the background):

```
{
	default_bind 127.0.0.1 [::1]
	auto_https disable_redirects
}

https://finpanel.localhost:8443 {
	tls internal
	reverse_proxy 127.0.0.1:8080
}
```

`caddy run` and `caddy start` stop when the computer restarts. On macOS, to keep Caddy running, save the `Caddyfile` as `$(brew --prefix)/etc/Caddyfile` instead and run `brew services start caddy`.

`default_bind` keeps Caddy on loopback, and `disable_redirects` stops it from opening an http-to-https redirect listener on port 80. The port is 8443 rather than 443 because macOS lets an ordinary user listen below port 1024 only on all interfaces, so it refuses a loopback-only listener on 443. Port 8443 needs no admin rights anywhere.

While Caddy is running (in another terminal if you started it with `caddy run`), run `caddy trust` once so your browser trusts Caddy's certificates. It asks for your password. Then, in `.env`:

```
FINPANEL_PUBLIC_URL=https://finpanel.localhost:8443
FINPANEL_TRUSTED_PROXIES=<the gateway, see Trust your proxy>/32
```

Restart finpanel (`docker compose up -d`) and open `https://finpanel.localhost:8443`. Names ending in `.localhost` point at your own computer. If your browser can't find the name, add `127.0.0.1 finpanel.localhost` to your hosts file. `FINPANEL_ENV` can stay `production`.

## Tailscale

[Tailscale](https://tailscale.com) connects your own devices in a private network, your *tailnet*. `tailscale serve` gives finpanel a real `https://<machine>.<tailnet>.ts.net` address, with a certificate Tailscale gets and renews for you. Only devices on your tailnet can open it.

1. Install Tailscale on the computer that runs finpanel, and on each device you will use finpanel from. Sign in to the same tailnet on each.
2. In Tailscale's admin console, on the DNS page, turn on MagicDNS and HTTPS certificates. Tailscale warns there that machine names are published in a public certificate log: if this computer's name says something you'd rather keep private, rename it first.
3. On the computer that runs finpanel:

   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:8080
   ```

   `--bg` keeps it running, also after a restart. `tailscale serve status` shows the address, `https://<machine>.<tailnet>.ts.net`. `tailscale serve --https=443 off` stops it.
4. In `.env`, set that address, then restart finpanel (`docker compose up -d`):

   ```
   FINPANEL_PUBLIC_URL=https://<machine>.<tailnet>.ts.net
   ```

   `FINPANEL_ENV` can stay `production`. Tailscale connects to finpanel from this computer, so also set `FINPANEL_TRUSTED_PROXIES` as in [Trust your proxy](#trust-your-proxy).

### Banks and Enable Banking on a tailnet address

When you connect a bank, Enable Banking and your bank send **your own browser** back to finpanel's redirect URL. Neither of them connects to finpanel itself. So a tailnet-only address works for connecting banks, as long as the browser you connect from is on your tailnet.

Enable Banking's form for a real-bank application also asks for links to a privacy policy and to terms. finpanel serves both, at `https://<machine>.<tailnet>.ts.net/legal/privacy` and `/legal/terms`, but only your tailnet can open them. Enable Banking accepted such local-only links when an application was registered with them (checked in October 2026). We still don't know whether **Request unrestriction**, which finpanel's guide doesn't need, requires them to open from the internet. If Enable Banking asks for links it can open, you have two options:

- **Open only the two pages to the internet** with Tailscale Funnel, on a port of their own:

  ```bash
  tailscale funnel --bg --https=8443 --set-path=/legal http://127.0.0.1:8080/legal
  ```

  Your links are then `https://<machine>.<tailnet>.ts.net:8443/legal/privacy` and `https://<machine>.<tailnet>.ts.net:8443/legal/terms`. Funnel opens a whole port to the internet, so keep it on 8443, never on 443 where finpanel itself is served. Check from a device that is not on your tailnet (a phone on mobile data): both links should load, and neither `https://<machine>.<tailnet>.ts.net:8443/` nor `https://<machine>.<tailnet>.ts.net:8443/legal` should show finpanel. Funnel must be allowed in your tailnet's policy; the command says how if it isn't. `tailscale funnel --https=8443 --set-path=/legal off` closes it again.
- **Publish the texts somewhere else** that anyone can open, and use those links. The texts are in [docs/legal/](../legal/), and finpanel's guide has them under "Publish the texts yourself", where you can also paste your own links so the guide offers them.

Either way, enter the links in Enable Banking's form as the [Enable Banking guide](enable-banking.md) describes.

## Trust your proxy

Tell finpanel which address the proxy connects from, so that per-IP rate limits, the sessions list and the audit log see real client addresses rather than the proxy's.

For a proxy running on the same computer as finpanel (Caddy or Tailscale), that's the gateway of finpanel's Compose network, and it depends on your Docker setup. Find it with:

```
docker network inspect <compose-project>_default --format '{{(index .IPAM.Config 0).Gateway}}'
```

By default the Compose project is named after the folder finpanel runs from, so a checkout in `finpanel/` uses `finpanel_default`. Then set that gateway in `.env`:

```
FINPANEL_TRUSTED_PROXIES=<that gateway>/32
```

A proxy in another container connects from its own address on the network instead.

With the default (`127.0.0.1/32`, no proxy trusted), every request through a proxy counts against one shared sign-in rate limit. That is safe, but one client can then slow down sign-in for everyone.

If the proxy runs on another machine, set `FINPANEL_HTTP_BIND=0.0.0.0` so finpanel's port listens beyond this computer, trust that machine's address, and never expose plain HTTP beyond the proxy.

Trusting the gateway trusts every program on this computer that connects to finpanel's port, not only the proxy. finpanel therefore answers only at the address in `FINPANEL_PUBLIC_URL`, at IP addresses, and at names no one can register on the internet (`localhost`, names without a dot, and names ending in `.localhost`, `.local`, `.internal`, `.home.arpa` or `.lan`). Any other name gets the error 421, so a web page can't reach finpanel by pointing its own name at your computer. Caddy and Tailscale pass the address on as it is. If you use another proxy, have it pass the `Host` header on unchanged (for nginx: `proxy_set_header Host $host;`). To open finpanel under another name too, such as a name your router gives it (`nas.fritz.box`) or a second proxy's, list it in `.env`: `FINPANEL_ALLOWED_HOSTS=nas.fritz.box` (several names separated by commas), then run `docker compose up -d`.

## Your address and the redirect URL

`FINPANEL_PUBLIC_URL` is the address you open finpanel at. finpanel builds Enable Banking's redirect URL from it, never from what the browser shows: the redirect URL is that address followed by `/api/v1/banking/callback`, for example `https://finpanel.example.com/api/v1/banking/callback`.

- A plain `http://` address works only with `FINPANEL_ENV=development`, and only for a test-bank (Sandbox) application: Enable Banking refuses `http://` redirect URLs for Production.
- Coming from a trial on `http://localhost` with test banks: set `FINPANEL_ENV=production` with your new address, and restart finpanel (`docker compose up -d`). Your Sandbox application can't be turned into a real-bank one: register a new, Production application.
- If `FINPANEL_PUBLIC_URL` is wrong (say, still an old address while you actually open finpanel through a proxy), Enable Banking rejects every bank sign-in with a redirect mismatch. finpanel's guide always shows the exact redirect URL it sends: register that value, verbatim, and nothing else.
- If finpanel's address changes later (from `http` to `https`, or to another machine), add the new redirect URL to your Enable Banking application's "Allowed redirect URLs": on its card, open the ⋮ menu and choose "Edit". Until then, connecting or reconnecting a bank fails, and finpanel says which address to add.

Next: [connect your banks](enable-banking.md) with a real-bank (Production) application.
