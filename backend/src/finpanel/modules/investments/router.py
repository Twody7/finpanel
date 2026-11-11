from __future__ import annotations

import time
import uuid
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from pydantic import StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, data_keys, require_csrf, settings_service
from finpanel.modules.auth.models import User
from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import service
from finpanel.modules.investments.exchange import service as exchange
from finpanel.modules.investments.importers import degiro
from finpanel.modules.investments.importers import service as imports
from finpanel.modules.investments.importers.statement import MAX_FILE_BYTES
from finpanel.modules.investments.schemas import (
    BrokerImportCommitIn,
    BrokerImportCommitOut,
    BrokerImportPreviewOut,
    DeletedEntryOut,
    EntryIn,
    EntryOut,
    EntryPreviewOut,
    ExchangeRunOut,
    InstrumentOut,
    KrakenConnectIn,
    KrakenConnectOut,
    KrakenKeyIn,
    ListingIn,
    ListingOut,
    OverviewOut,
    OwnerUnitsOut,
    RecentEntriesOut,
    RecordOut,
    RefreshOut,
    RelistIn,
    SaveUndoIn,
)
from finpanel.modules.jobs.schemas import JobRunOut
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

router = APIRouter(prefix="/investments", tags=["investments"])


async def _children_on(
    db: AsyncSession, settings: SettingsService, user: User, body: EntryIn
) -> bool:
    """The switch, read under the children lock when the entry gives a child something."""
    locking = body.owner_child_id is not None or bool(body.children)
    return await household_service.children_on(db, settings, user.household_id, locking=locking)


# A name, ticker or ISIN: two characters at least, once trimmed.
SearchQuery = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80), Query()
]


@router.get("/overview", response_model=OverviewOut)
async def overview(
    owner: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> OverviewOut:
    """The household's holdings (or, with `owner`, a child's), grouped by kind, and split by
    kind and by sector."""
    return await service.overview(db, settings, user.household_id, owner)


@router.post(
    "/prices/refresh",
    response_model=RefreshOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_csrf)],
    responses={429: {"description": "Refreshed less than five minutes ago; see Retry-After"}},
)
async def refresh_prices(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> RefreshOut:
    """Queue a refresh of the household's prices now, whatever the hour (Ruling 52), or hand
    back the one already queued or running, and with it each connected Kraken account's sync
    (`exchange_runs`, Ruling 96), within the same five minutes. The page follows the runs to
    their end. At most one every five minutes: inside that, 429 with `Retry-After` and
    `retry_at`, and no Kraken sync is queued either."""
    run = await service.refresh_prices_now(db, user.household_id)
    synced = await exchange.queue_syncs(db, user.household_id)
    await db.commit()
    return RefreshOut(
        **run.model_dump(),
        exchange_runs=[ExchangeRunOut(account_id=a, run=r) for a, r in synced],
    )


# Kraken, read-only. Connecting is rate-limited in main.py: it hands a credential to Kraken.


@router.post(
    "/kraken",
    response_model=KrakenConnectOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
    responses={409: {"description": "Kraken refused the key, or didn't answer; see detail"}},
)
async def connect_kraken(
    body: KrakenConnectIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    keys: DataKeyProvider = Depends(data_keys),
) -> KrakenConnectOut:
    """Connect a Kraken account with a read-only key (only "Query Funds" ticked): one call
    to Kraken proves it, then the key is stored encrypted and never sent back, and the
    account's first sync is queued (`sync_run`, for the page to follow). A refused key, a key
    without Query Funds, one connected already, or Kraken not answering is a 409 saying what
    to do. While the household has a Kraken account, a key that isn't provably that account's
    is a 409 `maybe_same` naming them (`accounts`), until sent again with `another`."""
    connected = await exchange.connect(
        db,
        keys,
        user.id,
        user.household_id,
        display_name=body.display_name,
        key=body.key,
        secret=body.secret,
        another=body.another,
    )
    await db.commit()
    return KrakenConnectOut(
        account=await banking.account_out(db, user.household_id, connected.account_id),
        sync_run=connected.sync_run,
    )


@router.put(
    "/kraken/{account_id}",
    response_model=JobRunOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_csrf)],
    responses={409: {"description": "Kraken refused the key, or another account has it"}},
)
async def replace_kraken_key(
    account_id: uuid.UUID,
    body: KrakenKeyIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    keys: DataKeyProvider = Depends(data_keys),
) -> JobRunOut:
    """Put a new key on this Kraken account (Ruling 100), or connect a disconnected one again:
    its holdings and history stay. One call to Kraken proves the key first; a refusal leaves
    the old key as it was. Answers the account's sync, queued."""
    run = await exchange.replace_key(
        db, keys, user.id, user.household_id, account_id, key=body.key, secret=body.secret
    )
    await db.commit()
    return run


@router.delete(
    "/kraken/{account_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def disconnect_kraken(
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    """Forget the account's Kraken key. The account, its cash and its holdings stay; it is no
    longer synced."""
    await exchange.disconnect(db, user.id, user.household_id, account_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/search", response_model=list[ListingOut])
async def search(
    q: SearchQuery,
    coins: Annotated[bool, Query()] = True,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> list[ListingOut]:
    """Listings matching `q`, from Yahoo Finance and CoinGecko. `coins=false` asks Yahoo
    alone, for exchange listings only: the broker import's review (Ruling 92)."""
    # Rate-limited in main.py.
    return await service.search(db, settings, q, coins=coins)


@router.post("/instruments", response_model=InstrumentOut, dependencies=[Depends(require_csrf)])
async def add_instrument(
    body: ListingIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> InstrumentOut:
    """The household's instrument for this listing (created on first use), priced at once. Its
    logo and its sectors are fetched by the worker (unless the settings
    `investments.fetch_logos` and `investments.fetch_sectors` are off), never while this
    request waits."""
    instrument = await service.add_instrument(db, user.household_id, body.to_listing())
    has_logo = await service.queue_logo(db, settings, user.household_id, instrument.id)
    await service.queue_sectors(db, settings, user.household_id, instrument.id)
    out = service.instrument_out(instrument, has_logo=has_logo)
    await db.commit()
    await service.price_now(db, settings, user.household_id, out.id)
    return out


@router.post("/entries", response_model=RecordOut, dependencies=[Depends(require_csrf)])
async def record_entry(
    body: EntryIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> RecordOut:
    """Record a buy, a sale or a unit edit. A child's (`owner_child_id`) or a buy shared with
    children (`children`) only while children's savings is on."""
    out = await service.record_entry(
        db,
        user.id,
        user.household_id,
        body,
        rates=request.app.state.session_factory,
        children_on=await _children_on(db, settings, user, body),
    )
    await db.commit()
    return out


@router.post(
    "/entries/preview", response_model=EntryPreviewOut, dependencies=[Depends(require_csrf)]
)
async def preview_entry(
    body: EntryIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> EntryPreviewOut:
    """What `POST /entries` would do with this body, with the same refusals. Writes nothing:
    nothing is queued or audited, and no entry or cash is committed. Only the ECB's rates, when
    a foreign-currency buy needs them and none are stored yet, are fetched and kept, in a
    transaction of their own."""
    return await service.preview_entry(
        db,
        user.household_id,
        body,
        rates=request.app.state.session_factory,
        children_on=await _children_on(db, settings, user, body),
    )


# A logo changes only when finpanel fetches it again: a day in the browser's own cache.
LOGO_CACHE = "private, max-age=86400"


@router.get(
    "/instruments/{instrument_id}/logo",
    response_class=Response,
    responses={
        200: {
            "description": "The listing's logo, as finpanel keeps it",
            "content": {"image/png": {}, "image/jpeg": {}, "image/webp": {}},
        },
        304: {"description": "Not modified since the ETag sent"},
        404: {"description": "No logo kept for this listing"},
    },
)
async def logo(
    instrument_id: uuid.UUID,
    if_none_match: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    """The listing's logo, served from finpanel itself so the browser never asks a third
    party. Only PNG, JPEG or WEBP is ever kept (`logos.provider`)."""
    found = await service.logo(db, user.household_id, instrument_id)
    etag = f'"{found.etag}"'
    headers = {"ETag": etag, "Cache-Control": LOGO_CACHE, "X-Content-Type-Options": "nosniff"}
    if if_none_match is not None and etag in (t.strip() for t in if_none_match.split(",")):
        return Response(status_code=304, headers=headers)
    return Response(content=found.content, media_type=found.content_type, headers=headers)


@router.get(
    "/instruments/{instrument_id}/owners",
    response_model=OwnerUnitsOut,
    responses={409: {"description": "The account is in a child's name, or an exchange's"}},
)
async def owner_units(
    instrument_id: uuid.UUID,
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> OwnerUnitsOut:
    """Who holds what of the instrument in one of the household's own accounts: the
    household's units and each child's (none while children's savings is off), for Edit units
    to share a change between them."""
    return await service.owner_units(
        db,
        user.household_id,
        instrument_id,
        account_id,
        children_on=await household_service.children_enabled(settings),
    )


@router.get("/instruments/{instrument_id}/entries", response_model=list[EntryOut])
async def list_entries(
    instrument_id: uuid.UUID,
    owner: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[EntryOut]:
    return await service.list_entries(db, user.household_id, instrument_id, owner)


# Before any /entries/{entry_id} route, so "recent" is never read as an id.
@router.get("/entries/recent", response_model=RecentEntriesOut)
async def recent_entries(
    owner: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 4,
    before: Annotated[str | None, Query(max_length=200)] = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> RecentEntriesOut:
    """The owner's buys and sales across instruments, newest first (the household's own when
    `owner` is absent, as the overview). `before` is the `next` of the page before."""
    return await service.recent_entries(db, user.household_id, owner, limit=limit, before=before)


@router.post("/holdings/relist", response_model=InstrumentOut, dependencies=[Depends(require_csrf)])
async def relist(
    body: RelistIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> InstrumentOut:
    """Choose another market: everything held on `instrument_id` moves to `listing`, its
    prices paid converted when the currency differs."""
    instrument = await service.relist(
        db,
        user.id,
        user.household_id,
        body.instrument_id,
        body.listing.to_listing(),
        rates=request.app.state.session_factory,
    )
    has_logo = await service.queue_logo(db, settings, user.household_id, instrument.id)
    await service.queue_sectors(db, settings, user.household_id, instrument.id)
    out = service.instrument_out(instrument, has_logo=has_logo)
    await db.commit()
    await service.price_now(db, settings, user.household_id, out.id)
    return out


@router.delete(
    "/entries/{entry_id}", response_model=DeletedEntryOut, dependencies=[Depends(require_csrf)]
)
async def delete_entry(
    entry_id: uuid.UUID,
    owner: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> DeletedEntryOut:
    """Delete an entry from the overview's view (`owner`, as there): another owner's entry is
    not found."""
    out = await service.delete_entry(db, user.id, user.household_id, entry_id, owner)
    await db.commit()
    return out


@router.post(
    "/entries/undo", response_model=list[DeletedEntryOut], dependencies=[Depends(require_csrf)]
)
async def undo_save(
    body: SaveUndoIn,
    owner: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[DeletedEntryOut]:
    """Undo a save from the view it was made in (`owner`): every entry `POST /entries`
    answered goes, and the cash moves back once for the whole buy (Ruling 54)."""
    out = await service.undo_save(db, user.id, user.household_id, body.entry_ids, owner)
    await db.commit()
    return out


@router.post("/entries/restore", response_model=EntryOut, dependencies=[Depends(require_csrf)])
async def restore_entry(
    body: DeletedEntryOut,
    owner: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> EntryOut:
    """Undo a delete, from the view (`owner`) it was deleted in. A child's entry comes back
    only while children's savings is on."""
    children_on = await household_service.children_on(
        db, settings, user.household_id, locking=body.owner_child_id is not None
    )
    out = await service.restore_entry(
        db, user.id, user.household_id, body, owner, children_on=children_on
    )
    await db.commit()
    return out


# Imports: a one-time start from a broker's export. Rate-limited in main.py (20 an hour per
# client). nginx takes 6m on the XTB preview and 11m on DEGIRO's (two files), a little above
# 5 MB a file, so a file over it still gets the plain message below; each part is read at most
# one byte past the limit, and parsed in memory only (`importers.service`).


async def _upload(file: UploadFile, name: str) -> bytes:
    data = await file.read(MAX_FILE_BYTES + 1)
    imports.check_size(data, name)
    return data


@router.post(
    "/imports/xtb/preview",
    response_model=BrokerImportPreviewOut,
    dependencies=[Depends(require_csrf)],
)
async def preview_xtb_import(
    file: UploadFile = File(...),
    account_id: uuid.UUID | None = Form(None),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> BrokerImportPreviewOut:
    """XTB's account history report (the .xlsx, or the zip holding it): its lines, the listing
    each may be, its lots and what `account_id` already holds. Writes nothing."""
    started = time.monotonic()
    data = await _upload(file, "The file")
    statement = await imports.read_xtb(data, file.filename)
    return await imports.preview(
        db, settings, user.household_id, statement, account_id=account_id, started=started
    )


@router.post(
    "/imports/degiro/preview",
    response_model=BrokerImportPreviewOut,
    dependencies=[Depends(require_csrf)],
)
async def preview_degiro_import(
    portfolio: UploadFile = File(...),
    transactions: UploadFile = File(...),
    account_id: uuid.UUID | None = Form(None),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> BrokerImportPreviewOut:
    """DEGIRO's Portfolio.csv and Transactions.csv, as for XTB. Writes nothing."""
    started = time.monotonic()
    held = await _upload(portfolio, degiro.PORTFOLIO)
    trades = await _upload(transactions, degiro.TRANSACTIONS)
    statement = await imports.read_degiro(held, trades)
    return await imports.preview(
        db, settings, user.household_id, statement, account_id=account_id, started=started
    )


@router.post(
    "/imports/commit", response_model=BrokerImportCommitOut, dependencies=[Depends(require_csrf)]
)
async def commit_import(
    body: BrokerImportCommitIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> BrokerImportCommitOut:
    """Save the reviewed import in one transaction, the new account included. Lots already
    imported into the account are skipped (and counted), so saving the same file again adds
    nothing. Queues one price refresh for the page to follow (`prices_run`)."""
    children_on = await household_service.children_on(
        db,
        settings,
        user.household_id,
        locking=any(lot.owner_child_id is not None for lot in body.lots),
    )
    out = await imports.commit(
        db,
        settings,
        user.id,
        user.household_id,
        body,
        rates=request.app.state.session_factory,
        children_on=children_on,
    )
    await db.commit()
    return out
