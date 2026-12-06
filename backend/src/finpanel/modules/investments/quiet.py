"""Keep the household's holdings out of the logs.

httpx logs every request line at INFO, URL and query string included (httpcore, at DEBUG only,
is held at INFO by `core.logging.configure_logging`, so it logs nothing). A
request to a price or logo source names what is held: a Yahoo search carries an ISIN, a ticker
or a name (a broker import sends a whole portfolio of them), a chart or price call the ticker,
CoinGecko's calls a coin's id, a logo URL its symbol. Each adapter registers its hosts here;
their request lines are dropped. The ECB's carry nothing of the household's and still log.
"""

from __future__ import annotations

import logging

_HOSTS: set[str] = set()


class _QuietHoldingRequests(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        return not any(host in message for host in _HOSTS)


# One instance: addFilter ignores a filter it already holds, so re-importing adds nothing.
_QUIET = _QuietHoldingRequests()
logging.getLogger("httpx").addFilter(_QUIET)


def quiet(*hosts: str) -> None:
    """Never log a request line to these hosts."""
    _HOSTS.update(hosts)
