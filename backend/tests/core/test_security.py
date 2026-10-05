from starlette.requests import Request

from finpanel.core.security import client_ip


def _request(headers: dict[str, str], client_host: str | None = "127.0.0.1") -> Request:
    scope = {
        "type": "http",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "client": (client_host, 12345) if client_host else None,
    }
    return Request(scope)  # type: ignore[arg-type]


def test_client_ip_prefers_x_real_ip() -> None:
    # nginx sets X-Real-IP from $remote_addr (proxy_set_header overwrites any client
    # value), so it can be trusted.
    assert client_ip(_request({"X-Real-IP": "10.0.0.9"})) == "10.0.0.9"


def test_client_ip_falls_back_to_request_client_when_x_real_ip_is_junk() -> None:
    assert client_ip(_request({"X-Real-IP": "not-an-ip"})) == "127.0.0.1"


def test_client_ip_refuses_to_guess_when_only_x_forwarded_for_is_present() -> None:
    # X-Forwarded-For is `$proxy_add_x_forwarded_for` (appended, not overwritten), so its
    # first hop is attacker-controlled and must never be trusted for rate limits or audit.
    # Its presence without X-Real-IP also means the request bypassed the bundled nginx, so
    # the TCP peer is not the real client either: return None, not a guess.
    assert client_ip(_request({"X-Forwarded-For": "1.2.3.4"})) is None
    assert client_ip(_request({"Forwarded": "for=1.2.3.4"})) is None


def test_uvicorn_does_not_trust_proxy_headers() -> None:
    """Regression: `--proxy-headers --forwarded-allow-ips='*'` made uvicorn take the leftmost
    X-Forwarded-For entry as the client address, which the client itself controls."""
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    for f in (root / "entrypoint.sh", root.parent / "docker-compose.dev.yml"):
        text = f.read_text()
        assert "--proxy-headers" not in text and "forwarded-allow-ips" not in text, f


def test_client_ip_none_when_nothing_usable() -> None:
    assert client_ip(_request({}, client_host=None)) is None


def test_client_ip_none_when_request_client_host_is_also_junk() -> None:
    assert client_ip(_request({}, client_host="not-an-ip")) is None


def test_catch_all_rate_limit_key_ignores_the_session_cookie() -> None:
    from finpanel.core.security import by_client_ip

    scope = {
        "type": "http",
        "headers": [(b"cookie", b"finpanel_session=attacker-chosen"), (b"x-real-ip", b"10.0.0.9")],
        "client": ("127.0.0.1", 1),
    }
    assert by_client_ip(Request(scope)) == "10.0.0.9"  # type: ignore[arg-type]


def test_csp_matches_the_nginx_copy_and_forbids_plugins_and_frames() -> None:
    from pathlib import Path

    from finpanel.core.security import CSP

    assert "object-src 'none'" in CSP and "frame-src 'none'" in CSP
    inc = (Path(__file__).resolve().parents[3] / "deploy/nginx/security-headers.inc").read_text()
    assert f'"{CSP}"' in inc


def test_every_nginx_location_with_its_own_headers_reincludes_the_security_headers() -> None:
    # nginx drops every inherited add_header once a location declares one of its own, so a
    # location that sets Cache-Control but forgets this include serves no CSP, no HSTS and
    # no nosniff - silently.
    import re
    from pathlib import Path

    conf = (Path(__file__).resolve().parents[3] / "deploy/nginx/default.conf.template").read_text()
    blocks = re.findall(r"location [^{]+\{(.*?)\n    \}", conf, flags=re.S)
    assert blocks
    for body in blocks:
        if "add_header" in body:
            assert "include /etc/nginx/security-headers.inc;" in body, body
