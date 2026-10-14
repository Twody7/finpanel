"""Guards on deploy/nginx/default.conf.template: what it logs and how big a body it takes."""

from __future__ import annotations

import re
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parents[3] / "deploy/nginx/default.conf.template"


def test_access_log_records_declared_and_received_request_sizes() -> None:
    # A body that never finished arriving logs 400 with req_len far below declared_len; an
    # oversized one logs 413 with declared_len over the limit. Without these the two look alike.
    conf = TEMPLATE.read_text()
    fmt = re.search(r"log_format finpanel (.*?);\n", conf, flags=re.S)
    assert fmt, "log_format finpanel missing"
    for field in ("$status", "$http_content_length", "$request_length", "$request_time"):
        assert field in fmt.group(1), field
    # Never bodies or credentials in a log line.
    for secret in ("$request_body", "$http_cookie", "$http_x_csrf_token", "$http_authorization"):
        assert secret not in fmt.group(1), secret
    assert re.search(r"^    access_log /var/log/nginx/access.log finpanel;$", conf, flags=re.M)
