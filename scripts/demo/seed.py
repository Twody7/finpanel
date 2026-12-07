"""The demo household behind `make screenshots`: invented accounts, entries, rules and a plan.

Run inside the api container of a throwaway stack (scripts/screenshots.sh does both stages),
never against a real one:
    docker compose -p finpanel-demo exec -T api python - setup < scripts/demo/seed.py
    docker compose -p finpanel-demo exec -T -e DEMO_TOTP_SECRET=... api \
        python - bank [--no-confirm] < scripts/demo/seed.py
`setup` claims a fresh instance (started with FINPANEL_BOOTSTRAP_TOKEN=DEMO_TOKEN below), sets
up two-factor sign-in (everyone has it) and names the household, as the setup wizard would. Its
last line is `DEMO_TOTP_SECRET=<secret>`: every later sign-in (`bank`, given it as an
environment variable, and e2e/shots) makes its codes from it. Enable Banking's guide is
captured on that household, before any bank is connected. `bank` then brings everything else.

Everything goes through the API where there is one: the account, the household, categories,
the manual accounts, plan roles, rules (applied), hand-sorted entries, the Electricity and Water
utilities (typed readings, and last year's sheet), a tracker with its own account and entries
added by hand, net worth's assets and debts, the investments' listings and buys, the month close
and the plan's Confirm. Only what a real bank or a price source would bring is written straight
to the database: the "Demo Bank" connection, its four accounts, their balances (one at each
month end, and today's) and their entries, as a sync would; and the listings' daily prices,
sectors and logos, as Yahoo Finance and the logo sources would.

The listings (five invented ones, and Bitcoin) carry no Yahoo, Alpha Vantage or CoinGecko
symbol, and fetching logos is turned off before they are added: no price, sector or logo source
is ever asked about them. Their prices are seeded random walks, and their logos plain shapes
drawn here.

Google Drive is shown connected without ever asking Google: its settings are written straight
to the database after the demo's one backup has run (so the worker found Drive off and sent
nothing), with that run's result saying it reached Drive. Reading the connection and the
Backups tab never calls Google; only a backup, Test connection, Connect and Disconnect do, and
the capture uses none of them.

Every figure, name and merchant is invented. Dates follow the day it runs: twelve months of
entries up to today (so Home's 12-month chart is full), last month closed, this month's plan
confirmed with the Rainy-day savings transfer (half of the money) matched. `--no-confirm`
stops just before that Confirm, for a capture that confirms on camera.
"""

# ruff: noqa: S311  (invented fixtures; the seeded RNG is deliberate)
from __future__ import annotations

import asyncio
import hashlib
import math
import os
import random
import struct
import sys
import time
import urllib.parse
import uuid
import zlib
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pyotp
from sqlalchemy import select, update

from finpanel.core import master_key
from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.models_registry import import_all_models

import_all_models()

from finpanel.modules.banking.models import (  # noqa: E402
    Account,
    AccountBalance,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.expenses import transfers  # noqa: E402
from finpanel.modules.gdrive import descriptors as gdrive_descriptors  # noqa: E402
from finpanel.modules.gdrive import service as gdrive  # noqa: E402
from finpanel.modules.household.models import Household  # noqa: E402
from finpanel.modules.investments.models import (  # noqa: E402
    InstrumentLogo,
    InstrumentSector,
    Price,
)
from finpanel.modules.jobs.models import JobRun  # noqa: E402
from finpanel.modules.settings.models import Setting  # noqa: E402
from finpanel.modules.settings.service import DataKeyProvider, SettingsService  # noqa: E402

API = "http://127.0.0.1:8000/api/v1"
DEMO_USER = "demo"
# A throwaway stack's, published on purpose: scripts/screenshots.sh and the capture use them.
DEMO_PASSWORD = "Demo-household-2026!"  # noqa: S105
DEMO_TOKEN = "demo-setup-token"  # noqa: S105

# Google Drive, as connecting would have left it. Invented: Google never sees any of these.
DRIVE = {
    gdrive.CLIENT_ID: "123456789012-example.apps.googleusercontent.com",
    gdrive.CLIENT_SECRET: "demo-client-secret-not-real",
    gdrive.REFRESH_TOKEN: "demo-refresh-token-not-real",
    gdrive.FOLDER_ID: "demo-folder-id",
    gdrive.FOLDER_NAME_KEY: "finpanel backups",
    gdrive.ACCOUNT_EMAIL: "you@example.com",
}

HOUSEHOLD = "Example household"
BANK = "Demo Bank"
EVERYDAY = "Joint everyday"
SAVINGS = "Rainy-day savings"
BROKER = "Broker cash"
HOLIDAY = "Holiday pot"
WALLET = "Cash wallet"

# (display name, the bank's own name for it, invented IBAN: "DE00" never passes a checksum)
BANK_ACCOUNTS = [
    (EVERYDAY, "Joint current account", "DE00 1000 0000 0000 0012 34"),
    (SAVINGS, "Instant savings", "DE00 1000 0000 0000 0056 78"),
    (BROKER, "Brokerage cash account", "DE00 1000 0000 0000 0091 23"),
    (HOLIDAY, "Goal savings", "DE00 1000 0000 0000 0045 67"),
]

SALARY_A = ("ACME STUDIO LTD", "SALARY ACME STUDIO", Decimal("2450.00"), 25)
SALARY_B = ("RIVERBEND CLINIC", "SALARY RIVERBEND CLINIC", Decimal("1980.00"), 1)
RENT = ("OAKVIEW LETTINGS", "RENT FLAT 2B", Decimal("-950.00"), 2)
POWER = ("CITY POWER CO.", "DIRECT DEBIT CITY POWER CO.", 12)
WATER = ("AQUAWORKS", "DIRECT DEBIT AQUAWORKS", 18)
STREAM = ("STREAMBOX", "STREAMBOX MONTHLY", Decimal("-12.99"), 9)
# How many months of entries, before this one.
MONTHS = 12
# One bill per month, this month's first: MONTHS + 1 of them.
POWER_BILLS = [
    "-71.35", "-64.80", "-58.20", "-52.90", "-61.45", "-68.10", "-73.60",
    "-79.25", "-84.40", "-81.15", "-75.30", "-66.85", "-60.70",
]  # fmt: skip
WATER_BILLS = [
    "-23.40", "-25.10", "-24.75", "-27.15", "-22.90", "-26.30", "-24.05",
    "-21.85", "-23.95", "-26.80", "-25.45", "-22.60", "-24.30",
]  # fmt: skip


def log(msg: str) -> None:
    print(f"demo seed: {msg}", flush=True)


def fresh_code(secret: str) -> str:
    """The code of the next 30-second window. finpanel never takes a window twice, and each
    sign-in of a run (setup's, `bank`'s, e2e/shots' two) waits for a window of its own."""
    time.sleep(30 - time.time() % 30 + 0.5)
    return pyotp.TOTP(secret).now()


# --- the API ------------------------------------------------------------------------------


class Api:
    """A signed-in client. The session cookie is Secure, which a plain-http cookie jar would
    refuse to send back, so it travels as a header instead."""

    def __init__(self) -> None:
        self.http = httpx.Client(base_url=API, timeout=30)
        self.csrf = ""

    def bootstrap(self) -> str:
        """Claims the instance and sets up its two-factor sign-in, as the wizard's first step
        does. Returns the authenticator secret."""
        creds = {"username": DEMO_USER, "password": DEMO_PASSWORD}
        r = self.http.post("/setup/bootstrap", json={**creds, "bootstrap_token": DEMO_TOKEN})
        if r.status_code >= 400:
            raise SystemExit(f"bootstrap failed ({r.status_code}): is this the demo stack?")
        self._use_session(r)
        uri = self.post("/auth/totp/enroll")["otpauth_uri"]
        secret = urllib.parse.parse_qs(urllib.parse.urlparse(uri).query)["secret"][0]
        self.post("/auth/totp/confirm", {"code": pyotp.TOTP(secret).now()})
        return secret

    def sign_in(self, totp_secret: str) -> None:
        creds = {"username": DEMO_USER, "password": DEMO_PASSWORD}
        r = self.http.post("/auth/login", json=creds)
        if r.status_code >= 400 or r.json().get("status") != "totp_required":
            raise SystemExit(f"sign-in failed ({r.status_code}): is this the demo stack?")
        pre_auth = r.cookies.get("finpanel_preauth")
        r = self.http.post(
            "/auth/totp",
            json={"code": fresh_code(totp_secret)},
            headers={"Cookie": f"finpanel_preauth={pre_auth}"},
        )
        if r.status_code >= 400:
            raise SystemExit(f"two-factor sign-in failed ({r.status_code}): {r.text}")
        self._use_session(r)

    def _use_session(self, r: httpx.Response) -> None:
        token = r.cookies.get("finpanel_session")
        if not token:
            raise SystemExit("signing in returned no session")
        self.http.headers["Cookie"] = f"finpanel_session={token}"
        self.csrf = self.get("/auth/session")["csrf_token"]
        self.http.headers["X-CSRF-Token"] = self.csrf

    def _check(self, r: httpx.Response) -> Any:
        if r.status_code >= 400:
            raise SystemExit(f"{r.request.method} {r.request.url.path}: {r.status_code} {r.text}")
        return r.json() if r.content else None

    def get(self, path: str, **params: Any) -> Any:
        return self._check(self.http.get(path, params=params))

    def post(self, path: str, body: Any = None) -> Any:
        return self._check(self.http.post(path, json=body))

    def put(self, path: str, body: Any) -> Any:
        return self._check(self.http.put(path, json=body))

    def patch(self, path: str, body: Any) -> Any:
        return self._check(self.http.patch(path, json=body))


# --- the bank's side: what a sync would have stored ---------------------------------------


@dataclass
class Row:
    account: str
    day: date
    amount: Decimal
    counterparty: str | None
    text: str
    status: str = "booked"
    # Sorted by hand afterwards, into this category (by name).
    hand: str | None = None


def months_back(today: date, n: int) -> date:
    """The first day of the month `n` months before today's (after it, for a negative `n`)."""
    y, m = divmod(today.year * 12 + today.month - 1 - n, 12)
    return date(y, m + 1, 1)


def at(month: date, day: int) -> date:
    nxt = months_back(month, -1)
    return min(month.replace(day=day) if day <= 28 else month.replace(day=28), nxt - timedelta(1))


def amount(lo: str, hi: str) -> Decimal:
    a, b = int(Decimal(lo) * 100), int(Decimal(hi) * 100)
    return Decimal(random.randint(min(a, b), max(a, b))) / 100


def consumption_for(bill: Decimal, tariff: Decimal) -> Decimal:
    """What a bill buys at a steady tariff, give or take 3% (so a price per unit is plausible)."""
    noise = Decimal(random.randint(-30, 30)) / 1000
    return (bill / tariff * (1 + noise)).quantize(Decimal("0.1"))


def bank_rows(today: date) -> list[Row]:
    """MONTHS months of the household's bank entries, up to today. Seeded: the same day gives
    the same entries."""
    random.seed(2026)
    rows: list[Row] = []
    this_month = months_back(today, 0)

    def add(row: Row) -> None:
        if row.day <= today:
            rows.append(row)

    def card_day(month: date, first: int) -> date:
        """A day for a card payment; this month's fall on or before today, so even early in a
        month there are entries to categorise."""
        last = today.day if month == this_month else 28
        return at(month, random.randint(min(first, last), last))

    # The month before them too, for the salary that counts in the first of them.
    for back in range(MONTHS, -1, -1):
        month = months_back(today, back)
        current = month == this_month
        name, text, value, day = SALARY_A
        add(Row(EVERYDAY, at(month, day), value, name, f"{text} {month:%b %Y}".upper()))
        if back == MONTHS:
            continue
        name, text, value, day = SALARY_B
        add(Row(EVERYDAY, at(month, day), value, name, f"{text} {month:%b %Y}".upper()))
        name, text, value, day = RENT
        add(Row(EVERYDAY, at(month, day), value, name, f"{text} {month:%b %Y}".upper()))
        name, text, day = POWER
        add(Row(EVERYDAY, at(month, day), Decimal(POWER_BILLS[back]), name, text))
        name, text, day = WATER
        add(Row(EVERYDAY, at(month, day), Decimal(WATER_BILLS[back]), name, text))
        name, text, value, day = STREAM
        add(Row(EVERYDAY, at(month, day), value, name, text))
        # A month's pass, and the odd single ticket.
        hand = None if current else "Transport"
        add(
            Row(
                EVERYDAY,
                at(month, 3),
                Decimal("-39.00"),
                "METRO TRANSIT",
                "MONTHLY PASS",
                hand=hand,
            )
        )
        for _ in range(random.randint(1, 3)):
            add(
                Row(
                    EVERYDAY,
                    card_day(month, 4),
                    Decimal("-2.40"),
                    "METRO TRANSIT",
                    "SINGLE FARE",
                    hand=hand,
                )
            )
        hand = None if current else "Food"
        for _ in range(random.randint(7, 9)):
            add(
                Row(
                    EVERYDAY,
                    card_day(month, 1),
                    amount("-18.00", "-96.00"),
                    "CORNER GROCER",
                    "CARD PAYMENT CORNER GROCER",
                    hand=hand,
                )
            )
        for _ in range(random.randint(6, 10)):
            add(
                Row(
                    EVERYDAY,
                    card_day(month, 1),
                    amount("-2.80", "-6.50"),
                    "LITTLE BEAN CAFE",
                    "CARD PAYMENT LITTLE BEAN CAFE",
                    hand=hand,
                )
            )
        if back == 2:
            add(
                Row(
                    EVERYDAY,
                    at(month, 21),
                    Decimal("14.60"),
                    "CORNER GROCER",
                    "REFUND CORNER GROCER",
                    hand="Food",
                )
            )
        if not current:
            # Each earlier month's plan, carried out: about what the month left over, in
            # three transfers on two dates far enough apart that equal amounts still pair
            # one to one.
            base = Decimal(2760 + 20 * back)
            for dest, share, day in ((SAVINGS, 50, 4), (BROKER, 25, 4), (HOLIDAY, 25, 9)):
                moved = (base * share / 100).quantize(Decimal("1"))
                add(Row(EVERYDAY, at(month, day), -moved, None, f"TRANSFER TO {dest.upper()}"))
                add(Row(dest, at(month, day), moved, None, f"TRANSFER FROM {EVERYDAY.upper()}"))
    # The broker's debits for the buys into Broker cash, at that day's close.
    walks = price_walks(today)
    for symbol, account, buys in BUYS:
        for back, day, units in buys:
            if account != BROKER or back >= MONTHS:
                continue
            when = at(months_back(today, back), day)
            cost = Decimal(units) * close_on(walks[symbol], when) + BUY_FEE
            add(Row(BROKER, when, -cost, "CLEARPATH BROKERS", f"BUY {units} {symbol}"))
    # The holiday pot, spent.
    for back, day, value, name in (
        (6, 14, "-2180.00", "SUNWAVE TRAVEL"),
        (2, 20, "-640.00", "ALPINE LODGE"),
    ):
        add(
            Row(
                HOLIDAY,
                at(months_back(today, back), day),
                Decimal(value),
                name,
                f"CARD PAYMENT {name}",
            )
        )
    # Two card payments the bank hasn't booked yet.
    rows.append(
        Row(
            EVERYDAY,
            today,
            Decimal("-27.45"),
            "CORNER GROCER",
            "CARD PAYMENT CORNER GROCER",
            "pending",
        )
    )
    rows.append(
        Row(
            EVERYDAY,
            today - timedelta(days=1) if today.day > 1 else today,
            Decimal("-4.20"),
            "LITTLE BEAN CAFE",
            "CARD PAYMENT LITTLE BEAN CAFE",
            "pending",
        )
    )
    return rows


OPENING = {
    EVERYDAY: Decimal("1130.00"),
    SAVINGS: Decimal("21800.00"),
    BROKER: Decimal("3150.00"),
    HOLIDAY: Decimal("420.00"),
}


async def store_bank(today: date, rows: list[Row]) -> dict[str, Any]:
    """The Demo Bank connection, its accounts, balances and entries; transfers paired."""
    engine = make_engine(get_settings().database_url.get_secret_value())
    now = datetime.now(UTC)
    out: dict[str, Any] = {"ids": {}, "rows": {}}
    async with make_session_factory(engine)() as s:
        household = (await s.execute(select(Household))).scalar_one()
        conn = BankConnection(
            household_id=household.id,
            aspsp_name=BANK,
            aspsp_country="DE",
            # Never decrypted: the demo never syncs.
            session_id_encrypted=os.urandom(32),
            status="active",
            valid_until=now + timedelta(days=142),
            authorized_at=now - timedelta(days=38),
        )
        s.add(conn)
        await s.flush()
        accounts: dict[str, Account] = {}
        for i, (name, product, iban) in enumerate(BANK_ACCOUNTS):
            acc = Account(
                household_id=household.id,
                kind="bank",
                connection_id=conn.id,
                provider_uid=f"demo-{i}",
                iban=iban.replace(" ", ""),
                provider_name=product,
                product=product,
                display_name=name,
                currency="EUR",
                last_synced_at=now - timedelta(minutes=12),
                last_sync_status="ok",
            )
            s.add(acc)
            accounts[name] = acc
        await s.flush()
        ids: list[uuid.UUID] = []
        for n, r in enumerate(rows):
            booked = r.status == "booked"
            row = BankTransaction(
                household_id=household.id,
                account_id=accounts[r.account].id,
                dedupe_key=f"demo:{n}",
                amount=r.amount,
                currency="EUR",
                status=r.status,
                booking_date=r.day if booked else None,
                value_date=r.day if booked else None,
                transaction_date=r.day,
                effective_date=r.day,
                counterparty_name=r.counterparty,
                remittance_information=r.text,
                raw={"demo": True},
                last_seen_at=now,
            )
            s.add(row)
            await s.flush()
            ids.append(row.id)
            if r.hand:
                out["rows"].setdefault(r.hand, []).append(str(row.id))
        # A balance per account at each month end, as daily syncs would have left (net worth's
        # history reads them): its opening plus what was booked by then.
        for back in range(MONTHS, 0, -1):
            end = months_back(today, back - 1) - timedelta(days=1)
            for name, acc in accounts.items():
                total = OPENING[name] + sum(
                    (
                        r.amount
                        for r in rows
                        if r.account == name and r.status == "booked" and r.day <= end
                    ),
                    Decimal(0),
                )
                s.add(
                    AccountBalance(
                        account_id=acc.id,
                        amount=total,
                        currency="EUR",
                        balance_type="CLBD",
                        reference_date=end,
                        source="provider",
                        captured_at=datetime.combine(end, datetime.min.time(), UTC)
                        + timedelta(hours=22),
                    )
                )
        # And today's: its opening plus everything booked.
        for name, acc in accounts.items():
            total = OPENING[name] + sum(
                (r.amount for r in rows if r.account == name and r.status == "booked"),
                Decimal(0),
            )
            s.add(
                AccountBalance(
                    account_id=acc.id,
                    amount=total,
                    currency="EUR",
                    balance_type="CLBD",
                    reference_date=today,
                    source="provider",
                    captured_at=now - timedelta(minutes=12),
                )
            )
        await s.flush()
        paired = await transfers.pair_transfers(s, household.id, ids)
        await s.commit()
        log(f"{len(rows)} bank entries on {len(accounts)} accounts, {paired} transfers paired")
        out["ids"] = {name: str(acc.id) for name, acc in accounts.items()}
        out["household_id"] = household.id
    await engine.dispose()
    return out


async def store_transfer(account_ids: dict[str, str], value: Decimal, day: date) -> None:
    """This month's transfer to Rainy-day savings, as the bank would show it, paired."""
    engine = make_engine(get_settings().database_url.get_secret_value())
    now = datetime.now(UTC)
    async with make_session_factory(engine)() as s:
        household = (await s.execute(select(Household))).scalar_one()
        ids = []
        for n, (name, signed, text) in enumerate(
            (
                (EVERYDAY, -value, f"TRANSFER TO {SAVINGS.upper()}"),
                (SAVINGS, value, f"TRANSFER FROM {EVERYDAY.upper()}"),
            )
        ):
            row = BankTransaction(
                household_id=household.id,
                account_id=uuid.UUID(account_ids[name]),
                dedupe_key=f"demo:plan:{n}",
                amount=signed,
                currency="EUR",
                status="booked",
                booking_date=day,
                value_date=day,
                transaction_date=day,
                effective_date=day,
                counterparty_name=None,
                remittance_information=text,
                raw={"demo": True},
                last_seen_at=now,
            )
            s.add(row)
            await s.flush()
            ids.append(row.id)
        await transfers.pair_transfers(s, household.id, ids)
        await s.commit()
    await engine.dispose()


async def store_drive(run_id: str) -> None:
    """Google Drive connected, and the demo's backup run (`run_id`, already finished) reported
    as uploaded there. Written after that run, so the worker never had Drive to send to."""
    gdrive_descriptors.register()
    settings = get_settings()
    keys = DataKeyProvider(master_key.resolve(settings, create=False).key)
    engine = make_engine(settings.database_url.get_secret_value())
    async with make_session_factory(engine)() as s:
        svc = SettingsService(s, keys)
        for key, value in DRIVE.items():
            await svc.set(key, value, None)
        run = await s.get(JobRun, uuid.UUID(run_id))
        if run is None or run.finished_at is None:
            raise SystemExit("the demo backup run is missing")
        # Connected before the backup ran: the Backups tab reads only runs since then.
        await s.execute(
            update(Setting)
            .where(Setting.key.in_(list(DRIVE)))
            .values(updated_at=run.finished_at - timedelta(minutes=10))
        )
        run.metadata_ = {
            **run.metadata_,
            "drive": {
                "status": "uploaded",
                "file": run.metadata_["file"],
                "count": 1,
                "deleted": [],
                "reason": None,
            },
        }
        await s.commit()
    await engine.dispose()


# --- the price sources' side: what Yahoo Finance and the logo sources would have kept -------


@dataclass(frozen=True)
class Listing:
    """A demo listing: no source symbol, so no source is ever asked about it."""

    kind: str
    name: str
    symbol: str
    exchange: str
    # Its price a little over a year ago, and the yearly drift and daily swing of its walk.
    start: Decimal
    drift: float
    swing: float
    # The logo: background and foreground (RGB), and the shape drawn on it.
    colours: tuple[tuple[int, int, int], tuple[int, int, int]]
    shape: str
    # Sector fractions (to six places, adding to one); a coin has none.
    sectors: dict[str, str] | None = None


LISTINGS = [
    Listing(
        "etf", "Northwind Global Equity UCITS ETF", "NWGE", "GER", Decimal("96.40"), 0.11,
        0.008, ((37, 99, 235), (255, 255, 255)), "ring",
        {
            "technology": "0.300000", "financials": "0.180000", "health_care": "0.140000",
            "industrials": "0.140000", "consumer_discretionary": "0.120000",
            "consumer_staples": "0.070000", "energy": "0.050000",
        },
    ),
    Listing(
        "etf", "Meridian Europe Dividend ETF", "MEDV", "AMS", Decimal("31.20"), 0.06, 0.007,
        ((13, 148, 136), (255, 255, 255)), "bars",
        {
            "financials": "0.300000", "consumer_staples": "0.180000", "health_care": "0.160000",
            "industrials": "0.140000", "energy": "0.120000", "utilities": "0.100000",
        },
    ),
    Listing(
        "fund", "Bluewater Global Bond Fund", "BWGB", "GER", Decimal("10.18"), 0.02, 0.002,
        ((71, 85, 105), (226, 232, 240)), "wave", {"bonds_cash": "1.000000"},
    ),
    Listing(
        "stock", "Lumen Robotics", "LMRB", "GER", Decimal("58.10"), 0.18, 0.017,
        ((234, 88, 12), (255, 255, 255)), "diamond",
        {"industrials": "0.700000", "technology": "0.300000"},
    ),
    Listing(
        "stock", "Harbor Foods", "HRBF", "AMS", Decimal("24.35"), 0.04, 0.01,
        ((22, 163, 74), (255, 255, 255)), "dot", {"consumer_staples": "1.000000"},
    ),
    Listing(
        "crypto", "Bitcoin", "BTC", "CoinGecko", Decimal("61500"), 0.25, 0.025,
        ((245, 158, 11), (255, 255, 255)), "ring",
    ),
]  # fmt: skip


def logo_png(listing: Listing, size: int = 64) -> bytes:
    """A plain invented logo: a coloured disc with a shape on it, as a PNG."""
    bg, fg = listing.colours
    c = (size - 1) / 2
    rows = []
    for y in range(size):
        row = bytearray([0])  # no filter
        for x in range(size):
            dx, dy = (x - c) / c, (y - c) / c
            r = (dx * dx + dy * dy) ** 0.5
            if r > 1:
                row += bytes((0, 0, 0, 0))
                continue
            on = {
                "ring": 0.36 < r < 0.58,
                "dot": r < 0.42,
                "diamond": abs(dx) + abs(dy) < 0.58,
                "bars": abs(dy) < 0.5 and int((dx + 1) * 5) % 2 == 1,
                "wave": abs(dy - 0.25 * math.sin(dx * 6)) < 0.12,
            }[listing.shape]
            row += bytes((*(fg if on else bg), 255))
        rows.append(bytes(row))

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
        + chunk(b"IEND", b"")
    )


# Each walk's seed, picked so the year reads plausibly: most listings up since January, some
# down over the last 30 days.
WALK_SEEDS = {"NWGE": 5, "MEDV": 14, "BWGB": 1, "LMRB": 27, "HRBF": 0, "BTC": 3}


def price_walk(listing: Listing, days: list[date]) -> dict[date, Decimal]:
    """A seeded random walk from `start`, one close a trading day (every day for a coin)."""
    rnd = random.Random(f"{listing.symbol}{WALK_SEEDS[listing.symbol]}")
    value = float(listing.start)
    out: dict[date, Decimal] = {}
    for day in days:
        if listing.kind != "crypto" and day.weekday() >= 5:
            continue
        value *= 1 + listing.drift / 252 + rnd.gauss(0, listing.swing)
        places = Decimal("1") if listing.kind == "crypto" else Decimal("0.01")
        out[day] = Decimal(str(value)).quantize(places)
    return out


def price_walks(today: date) -> dict[str, dict[date, Decimal]]:
    """Every listing's closes, by symbol, from the first day of the month MONTHS + 1 months
    before this one through today."""
    first = months_back(today, MONTHS + 1)
    days = [first + timedelta(days=n) for n in range((today - first).days + 1)]
    return {listing.symbol: price_walk(listing, days) for listing in LISTINGS}


def close_on(walk: dict[date, Decimal], day: date) -> Decimal:
    """The close of that day, else the last one before it (a weekend)."""
    return walk[max(d for d in walk if d <= day)]


async def store_prices(today: date, instruments: dict[str, str]) -> dict[str, dict[date, Decimal]]:
    """Each listing's daily closes from MONTHS + 1 months ago, today's quote, its sectors and
    its logo, as the sources would have kept them. Returns the closes by symbol."""
    engine = make_engine(get_settings().database_url.get_secret_value())
    now = datetime.now(UTC)
    closes = price_walks(today)
    async with make_session_factory(engine)() as s:
        for listing in LISTINGS:
            iid = uuid.UUID(instruments[listing.symbol])
            walk = closes[listing.symbol]
            provider = "coingecko" if listing.kind == "crypto" else "yahoo"
            for day, value in walk.items():
                close = datetime.combine(day, datetime.min.time(), UTC) + timedelta(hours=17)
                s.add(
                    Price(
                        instrument_id=iid,
                        as_of=min(close, now),
                        day=day,
                        price=value,
                        currency="EUR",
                        provider=provider,
                        is_close=day < today,
                    )
                )
            png = logo_png(listing)
            s.add(
                InstrumentLogo(
                    instrument_id=iid,
                    content=png,
                    content_type="image/png",
                    etag=hashlib.sha256(png).hexdigest(),
                    fetched_at=now,
                )
            )
            if listing.sectors:
                s.add(
                    InstrumentSector(
                        instrument_id=iid, weights=listing.sectors, source="yahoo", fetched_at=now
                    )
                )
        await s.commit()
    await engine.dispose()
    return closes


# --- the household, through the API ------------------------------------------------------


def setup() -> None:
    """What the setup wizard does: the account, the household and its categories."""
    api = Api()
    secret = api.bootstrap()
    # Tours are on for a new person: off, so no screenshot catches an overlay.
    api.put("/auth/tours", {"off": True})
    api.post("/setup/encryption-key/ack")
    # en-GB: day-first dates, which read plainly to a European household (a EUR demo).
    api.patch("/household", {"name": HOUSEHOLD, "base_currency": "EUR", "locale": "en-GB"})
    api.post("/categories/seed")
    api.post("/categories", {"name": "Subscriptions", "emoji": "📺", "kind": "expense"})
    api.post("/setup/complete")
    log(f"household '{HOUSEHOLD}' set up")
    # An invented household's secret on a throwaway stack: scripts/screenshots.sh reads it.
    print(f"DEMO_TOTP_SECRET={secret}", flush=True)


TRACKER = "Garden studio build"
STUDIO_FUND = "Studio fund"
# (category, emoji, [(months back, day, amount, description)]); months back None: no date.
STUDIO = [
    ("Groundworks", "\U0001f69c", [
        (5, 6, "-1480.00", "GROUNDWORK HIRE - BASE AND FOOTINGS"),
        (5, 19, "-312.40", "BUILDERS MERCHANT - GRAVEL AND MEMBRANE"),
    ]),
    ("Timber frame", "\U0001fab5", [
        (4, 3, "-2265.00", "OAKRIDGE TIMBER YARD - FRAME KIT"),
        (3, 14, "-684.90", "OAKRIDGE TIMBER YARD - CLADDING BOARDS"),
        (None, 0, "-145.00", "Offcuts and fixings from a neighbour"),
    ]),
    ("Windows & doors", "\U0001fa9f", [
        (3, 22, "-1890.00", "BRIGHTLINE GLAZING - BIFOLD DOOR"),
        (2, 9, "-436.00", "BRIGHTLINE GLAZING - SKYLIGHT"),
    ]),
    ("Insulation", "\U0001f9f1", [
        (2, 17, "-528.75", "THERMAWOOL SUPPLIES"),
    ]),
    ("Electrics", "\U0001f50c", [
        (1, 8, "-740.00", "VOLTA ELECTRICS - FIRST FIX"),
        (0, 2, "-96.30", "LAMPLIGHT STORE - FITTINGS"),
    ]),
]  # fmt: skip


def tracker(api: Api, today: date) -> None:
    """A garden studio being built, followed by its total so far: its own account, its
    categories and its entries, added by hand (one without a date)."""
    t = api.post("/trackers", {"name": TRACKER, "kind": "out", "follow_by": "total"})
    fund = api.post(
        "/accounts",
        {
            "display_name": STUDIO_FUND,
            "manual_kind": "other",
            "currency": "EUR",
            "amount": "1350.00",
        },
    )
    api.post(f"/trackers/{t['id']}/accounts", {"account_id": fund["id"]})
    n = 0
    for name, emoji, entries in STUDIO:
        cat = api.post(
            f"/trackers/{t['id']}/categories", {"name": name, "emoji": emoji, "kind": "expense"}
        )
        for back, day, value, text in entries:
            when = None if back is None else at(months_back(today, back), day)
            if when is not None and when > today:
                when = today
            api.post(
                "/transactions",
                {
                    "account_id": fund["id"],
                    "effective_date": None if when is None else when.isoformat(),
                    "amount": value,
                    "description": text,
                    "category_id": cat["id"],
                },
            )
            n += 1
    log(f"tracker '{TRACKER}': {len(STUDIO)} categories, {n} entries added by hand")


def net_worth(api: Api, today: date) -> None:
    """What no bank tracks: a car and its loan, and gold coins kept as quick to sell."""
    start = months_back(today, MONTHS + 1)
    items = [
        ("Family car", "vehicle", False, "18400", [(6, "16900"), (1, "15800")]),
        ("Car loan", "loan", False, "12600", [(m, str(12600 - 290 * (13 - m))) for m in (9, 5, 1)]),
        ("Gold coins", "other_asset", True, "2350", [(4, "2610"), (1, "2780")]),
    ]  # fmt: skip
    for name, kind, liquid, value, later in items:
        item = api.post(
            "/networth/items",
            {
                "name": name,
                "kind": kind,
                "currency": "EUR",
                "liquid": liquid,
                "value": value,
                "since": start.isoformat(),
            },
        )
        for back, amount_ in later:
            day = months_back(today, back) - timedelta(days=1)
            api.post(
                f"/networth/items/{item['id']}/values", {"day": day.isoformat(), "amount": amount_}
            )
    log(f"net worth: {len(items)} assets and debts")


# (symbol, account, [(months back, day, units)])
# What the household held before the year the bank's entries cover, bought on the 10th of the
# month before them; then a monthly buy of the world ETF with what the plan moves to Broker
# cash, and the odd one-off. A buy into Broker cash after the first month shows in its entries
# (bank_rows), as the broker's debit would. (symbol, account, [(months back, day, units)]);
# account None: the crypto wallet.
HELD_BEFORE = MONTHS + 1
BUYS = [
    ("NWGE", BROKER, [(HELD_BEFORE, 10, "120")] + [(b, 6, "6") for b in range(MONTHS - 1, 0, -1)]),
    ("MEDV", BROKER, [(HELD_BEFORE, 10, "200")]),
    ("BWGB", BROKER, [(HELD_BEFORE, 10, "300")]),
    ("LMRB", BROKER, [(HELD_BEFORE, 10, "25"), (4, 20, "15")]),
    ("HRBF", BROKER, [(HELD_BEFORE, 10, "80")]),
    ("BTC", None, [(HELD_BEFORE, 10, "0.035"), (3, 3, "0.012")]),
]
BUY_FEE = Decimal("1.00")


def investments(api: Api, ids: dict[str, str], today: date) -> None:
    """The invented listings, their prices, and a year of buys into Broker cash and a crypto
    wallet; then waits for the worker's snapshots of those days."""
    api.put("/settings/investments.fetch_logos", {"value": False})
    wallet = api.post("/accounts", {"display_name": "Cold wallet", "manual_kind": "crypto_wallet"})
    instruments = {}
    for listing in LISTINGS:
        out = api.post(
            "/investments/instruments",
            {
                "kind": listing.kind,
                "name": listing.name,
                "symbol": listing.symbol,
                "exchange": listing.exchange,
                "currency": "EUR",
            },
        )
        instruments[listing.symbol] = out["id"]
    closes = asyncio.run(store_prices(today, instruments))
    n = 0
    for symbol, account, buys in BUYS:
        for back, day, units in buys:
            when = at(months_back(today, back), day)
            api.post(
                "/investments/entries",
                {
                    "type": "buy",
                    "instrument_id": instruments[symbol],
                    "account_id": ids[account] if account else wallet["id"],
                    "day": when.isoformat(),
                    "units": units,
                    "price": str(close_on(closes[symbol], when)),
                    "fees": str(BUY_FEE) if account else None,
                },
            )
            n += 1
    for _ in range(90):
        runs = api.get("/jobs/investments.snapshot/runs")
        if runs and not any(r["status"] in ("queued", "running") for r in runs):
            break
        time.sleep(2)
    else:
        raise SystemExit("the investments' snapshots never finished")
    overview = api.get("/investments/overview")
    if not overview.get("by_sector"):
        raise SystemExit(f"the investments show no sectors: {overview}")
    log(f"investments: {len(LISTINGS)} listings, {n} buys, worth {overview['worth']}")


def bank(*, confirm: bool) -> None:
    today = datetime.now(UTC).date()
    this_month = months_back(today, 0)
    last_month = months_back(today, 1)
    api = Api()
    secret = os.environ.get("DEMO_TOTP_SECRET")
    if not secret:
        raise SystemExit("bank needs DEMO_TOTP_SECRET, the line `setup` printed last")
    api.sign_in(secret)
    cats = {c["name"]: c["id"] for c in api.get("/categories")}

    rows = bank_rows(today)
    stored = asyncio.run(store_bank(today, rows))
    ids: dict[str, str] = stored["ids"]
    wallet = api.post(
        "/accounts",
        {"display_name": WALLET, "manual_kind": "cash", "currency": "EUR", "amount": "60.00"},
    )
    ids[WALLET] = wallet["id"]

    # Roles: everyday keeps a buffer, the rest share what is left (50/25/25).
    roles = [
        (EVERYDAY, {"role": "everyday", "buffer": "100"}),
        (SAVINGS, {"role": "savings", "share": "50"}),
        (BROKER, {"role": "investing", "share": "25"}),
        (HOLIDAY, {"role": "savings", "share": "25"}),
    ]
    for name, body in roles:
        api.put(f"/plan/settings/accounts/{ids[name]}", body)

    # Six rules: one with an exact amount, one with a month shift.
    rules = [
        {
            "pattern": "acme studio",
            "label": "Salary (Acme Studio)",
            "category": "Salary",
            # Paid on the 25th, for the month after.
            "month_shift": {"next_month_from_day": 20},
        },
        {"pattern": "riverbend clinic", "label": "Salary (Riverbend Clinic)", "category": "Salary"},
        {"pattern": "oakview lettings", "label": "Rent", "category": "Rent"},
        {"pattern": "city power co", "label": "City Power Co.", "category": "Electricity"},
        {"pattern": "aquaworks", "label": "AquaWorks", "category": "Water"},
        {
            "pattern": "streambox",
            "label": "StreamBox",
            "category": "Subscriptions",
            "amount": {"value": "-12.99", "currency": "EUR"},
        },
    ]
    for r in rules:
        body = {
            "pattern": r["pattern"],
            "label": r["label"],
            "action": "categorise",
            "category_ids": [cats[r["category"]]],
            "is_recurring": True,
            "apply": True,
        }
        if "month_shift" in r:
            body["month_shift"] = r["month_shift"]
        if "amount" in r:
            body["amount"] = r["amount"]
        api.post("/rules", body)
    log(f"{len(rules)} rules, applied")

    # The months before this one were sorted by hand; this month's card payments wait.
    for category, entry_ids in stored["rows"].items():
        for i in range(0, len(entry_ids), 100):
            api.post(
                "/transactions/triage",
                {
                    "ids": entry_ids[i : i + 100],
                    "outcome": {"kind": "category", "category_id": cats[category]},
                },
            )

    log("hand-sorted entries done")

    # Electricity and Water as utilities. Paid shows from Expenses (expenses_live, the months the
    # bank covers) and from a sheet (last year's earlier months); no Expenses spreadsheet import
    # is seeded, as it would replace those months' bank entries. A typed reading for each past
    # bank month follows its bill at a steady invented tariff, so the price per unit barely moves.
    units = {"Electricity": "kWh", "Water": "m\u00b3"}
    for name, unit in units.items():
        api.patch(f"/categories/{cats[name]}", {"is_utility": True, "unit": unit})
    first = months_back(today, MONTHS - 1)
    bills = {"Electricity": POWER_BILLS, "Water": WATER_BILLS}
    tariffs = {"Electricity": Decimal("0.28"), "Water": Decimal("3.4")}  # per kWh, per m3
    readings = 0
    for name, table in bills.items():
        for back in range(MONTHS - 1, 0, -1):
            month = months_back(today, back)
            value = consumption_for(abs(Decimal(table[back])), tariffs[name])
            api.put(f"/utilities/{cats[name]}/months/{month:%Y-%m}", {"consumption": str(value)})
            readings += 1
    sheet_year = today.year - 1
    sheets = []
    for name, table in bills.items():
        amounts = [abs(Decimal(v)) for v in table]
        consumption: dict[str, str] = {}
        paid: dict[str, str] = {}
        for m in range(1, 13):
            if date(sheet_year, m, 1) >= first:
                continue
            bill = amount(str(min(amounts)), str(max(amounts)))
            paid[str(m)] = str(bill)
            # Last year's tariff was about 5% lower.
            consumption[str(m)] = str(consumption_for(bill, tariffs[name] * Decimal("0.95")))
        if consumption:
            sheets.append(
                {
                    "sheet": name,
                    "category_id": cats[name],
                    "consumption": consumption,
                    "paid": paid,
                }
            )
    if sheets:
        api.post(
            "/utilities/import/commit",
            {
                "file_name": f"utilities-{sheet_year}.xlsx",
                "year": sheet_year,
                "sheets": sheets,
                "dry_run": False,
            },
        )
    log(f"utilities: {readings} readings typed, {sheet_year}'s earlier months from a sheet")

    tracker(api, today)
    net_worth(api, today)
    investments(api, ids, today)

    api.post(f"/plan/{last_month:%Y-%m}/close")
    log(f"{last_month:%B %Y} closed")

    # One backup, so Admin -> Backups has a last run to show (the worker polls every 10s).
    run = api.post("/jobs/backup.run/run")
    for _ in range(60):
        run = api.get(f"/jobs/runs/{run['id']}")
        if run["status"] not in ("queued", "running"):
            break
        time.sleep(2)
    if run["status"] != "success":
        raise SystemExit(f"the backup ended {run['status']}: {run['error']}")
    log("a backup taken")
    asyncio.run(store_drive(run["id"]))
    drive = api.get("/backup/status")["drive"]
    if not drive["connected"] or drive["last_file"] != run["metadata"]["file"]:
        raise SystemExit(f"Google Drive doesn't read as connected with that backup: {drive}")
    log("Google Drive connected (invented), the backup on it")

    plan = api.get(f"/plan/{this_month:%Y-%m}")
    if plan["status"] != "ready":
        raise SystemExit(f"this month's plan is {plan['status']}, not ready")
    line = next(t for t in plan["transfers"] if t["display_name"] == SAVINGS)
    asyncio.run(store_transfer(ids, Decimal(line["amount"]), today))
    log(f"transfer of {line['amount']} to {SAVINGS} booked today")
    if confirm:
        api.post(f"/plan/{this_month:%Y-%m}/confirm", {})
        done = api.get("/plan/current")
        n, total = done["transfers_done"], done["transfers_total"]
        log(f"{this_month:%B %Y} confirmed: {n} of {total} transfers done")
    else:
        log(f"{this_month:%B %Y} left to confirm")


if __name__ == "__main__":
    stage = sys.argv[1] if len(sys.argv) > 1 else ""
    if stage == "setup":
        setup()
    elif stage == "bank":
        bank(confirm="--no-confirm" not in sys.argv)
    else:
        raise SystemExit("usage: seed.py setup | bank [--no-confirm]")
