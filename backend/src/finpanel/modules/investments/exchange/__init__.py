"""Exchanges finpanel reads balances from with a read-only key: Kraken. `provider.py` is the
port, `kraken.py` the only file that knows Kraken's URLs, signing and fields, `service.py`
what a connection and a sync do, and `jobs.py` the scheduled sync."""
