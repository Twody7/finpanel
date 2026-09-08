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


def test_client_ip_ignores_x_forwarded_for() -> None:
    # X-Forwarded-For is `$proxy_add_x_forwarded_for` (appended, not overwritten), so its
    # first hop is attacker-controlled and must never be trusted for rate limits or audit.
    assert client_ip(_request({"X-Forwarded-For": "1.2.3.4"})) == "127.0.0.1"


def test_client_ip_none_when_nothing_usable() -> None:
    assert client_ip(_request({}, client_host=None)) is None


def test_client_ip_none_when_request_client_host_is_also_junk() -> None:
    assert client_ip(_request({}, client_host="not-an-ip")) is None
