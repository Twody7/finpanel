"""Where a listing trades, by the name people know the market by.

A listing's `exchange` is the code its source gives it: Yahoo's ("GER", "NMS", "LSE") for
shares, ETFs and funds, `coingecko.EXCHANGE` for coins. It stays the stored identity; this is
only how it is shown. A code missing here is shown as it is.
"""

from __future__ import annotations

from finpanel.modules.investments.pricing.coingecko import EXCHANGE as COINGECKO

# Yahoo's exchange codes (its search's `exchange`, its chart's `exchangeName`).
YAHOO: dict[str, str] = {
    # United States
    "NMS": "NASDAQ",
    "NGM": "NASDAQ",
    "NCM": "NASDAQ",
    "NAS": "NASDAQ",
    "NYQ": "NYSE",
    "NYS": "NYSE",
    "ASE": "NYSE American",
    "PCX": "NYSE Arca",
    "BTS": "Cboe US",
    "PNK": "OTC Markets",
    "OQB": "OTC Markets",
    "OQX": "OTC Markets",
    # Germany
    "GER": "Xetra",
    "FRA": "Frankfurt",
    "BER": "Berlin",
    "DUS": "Düsseldorf",
    "HAM": "Hamburg",
    "HAN": "Hanover",
    "MUN": "Munich",
    "STU": "Stuttgart",
    # The rest of Europe
    "LSE": "London",
    "IOB": "London",
    "AMS": "Amsterdam",
    "PAR": "Paris",
    "BRU": "Brussels",
    "LIS": "Lisbon",
    "ISE": "Dublin",
    "MIL": "Milan",
    "TLO": "EuroTLX",
    "MCE": "Madrid",
    "EBS": "Swiss",
    "VTX": "Swiss",
    "VIE": "Vienna",
    "CPH": "Copenhagen",
    "STO": "Stockholm",
    "HEL": "Helsinki",
    "OSL": "Oslo",
    "ICE": "Iceland",
    "WSE": "Warsaw",
    "PRA": "Prague",
    "BUD": "Budapest",
    "ATH": "Athens",
    "IST": "Istanbul",
    "CXE": "Cboe Europe",
    # The Americas
    "TOR": "Toronto",
    "VAN": "TSX Venture",
    "CNQ": "CSE",
    "NEO": "Cboe Canada",
    "MEX": "Mexico",
    "SAO": "São Paulo",
    "BUE": "Buenos Aires",
    "SGO": "Santiago",
    "BVC": "Colombia",
    # Asia and Oceania
    "ASX": "ASX",
    "NZE": "NZX",
    "JPX": "Tokyo",
    "HKG": "Hong Kong",
    "SHH": "Shanghai",
    "SHZ": "Shenzhen",
    "TAI": "Taiwan",
    "TWO": "Taipei Exchange",
    "KSC": "Korea",
    "KOE": "KOSDAQ",
    "SES": "Singapore",
    "NSI": "NSE India",
    "BSE": "BSE India",
    "JKT": "Jakarta",
    "KLS": "Kuala Lumpur",
    "SET": "Thailand",
    # The Middle East and Africa
    "TLV": "Tel Aviv",
    "SAU": "Tadawul",
    "JNB": "Johannesburg",
}

NAMES: dict[str, str] = {**YAHOO, COINGECKO.upper(): "Crypto"}


def exchange_name(code: str) -> str:
    """The market's name ("Xetra" for "GER"); the code itself when it isn't known."""
    return NAMES.get(code.upper(), code) if code else code
