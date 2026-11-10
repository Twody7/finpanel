import type { Account } from "@/features/accounts/useAccounts";
import type { Entry, Line, Listing, Overview, RecentEntry } from "./api";

// Invented instruments, accounts and figures only. Decimals stay strings, as the API sends
// them: units and prices with ten decimals, money with two.

export function lineFixture(overrides: Partial<Line> = {}): Line {
  return {
    instrument: {
      id: "i-gix",
      kind: "etf",
      name: "Global Index Fund",
      symbol: "GIX",
      exchange: "GER",
      exchange_name: "Xetra",
      currency: "EUR",
      isin: null,
      coingecko_id: null,
      has_logo: false,
    },
    units: "12.0000000000",
    price: {
      amount: "100.0000000000",
      currency: "EUR",
      as_of: "2026-10-24T08:10:00Z",
      day: "2026-10-24",
      is_close: false,
      stale: false,
      day_change_pct: null,
      base_amount: "100.0000000000",
    },
    value: "1200.00",
    accounts: [
      {
        account_id: "a-broker",
        display_name: "Broker One",
        units: "12.0000000000",
        by_hand: true,
      },
    ],
    can_buy_more: true,
    next_price_at: null,
    upcoming: null,
    sold_out: false,
    ...overrides,
  };
}

export const coinLine = (overrides: Partial<Line> = {}): Line =>
  lineFixture({
    instrument: {
      id: "i-coin",
      kind: "crypto",
      name: "Example Coin",
      symbol: "EXC",
      exchange: "CoinGecko",
      exchange_name: "Crypto",
      currency: "EUR",
      isin: null,
      coingecko_id: "example-coin",
      has_logo: false,
    },
    units: "1.2040000000",
    price: {
      amount: "415.2800000000",
      currency: "EUR",
      as_of: "2026-10-24T08:10:00Z",
      day: "2026-10-24",
      is_close: false,
      stale: false,
      day_change_pct: null,
      base_amount: "415.2800000000",
    },
    value: "500.00",
    accounts: [
      {
        account_id: "a-wallet",
        display_name: "Hardware wallet",
        units: "0.9936000000",
        by_hand: true,
      },
      {
        account_id: "a-exchange",
        display_name: "Coin exchange",
        units: "0.2104000000",
        by_hand: true,
      },
    ],
    ...overrides,
  });

export function overviewFixture(overrides: Partial<Overview> = {}): Overview {
  return {
    currency: "EUR",
    prices_as_of: "2026-10-24T08:10:00Z",
    stale: 0,
    unpriced: 0,
    worth: "1700.00",
    last_30_days: {
      base_day: "2026-09-24",
      change: "50.00",
      pct: "3.03",
      added: "0.00",
      left_out: 0,
    },
    since_year: {
      base_day: "2025-12-31",
      change: "300.00",
      pct: "21.43",
      added: "200.00",
      left_out: 0,
    },
    split: [
      { kind: "etf", value: "1200.00", pct: "70.59" },
      { kind: "crypto", value: "500.00", pct: "29.41" },
    ],
    by_sector: [],
    sectors_pending: false,
    groups: [
      { kind: "etf", value: "1200.00", lines: [lineFixture()] },
      { kind: "crypto", value: "500.00", lines: [coinLine()] },
    ],
    owned_accounts: [],
    accounts: [
      { account_id: "a-broker", value: "1200.00" },
      { account_id: "a-wallet", value: "412.61" },
      { account_id: "a-exchange", value: "87.39" },
    ],
    exchanges: [],
    next_refresh_allowed_at: null,
    ...overrides,
  };
}

/** An open account as `GET /accounts` lists it: a manual broker cash account by default. */
export function accountFixture(overrides: Partial<Account> = {}): Account {
  return {
    id: "a-broker",
    kind: "manual",
    connection_id: null,
    aspsp_name: null,
    connection_status: null,
    display_name: "Broker One",
    provider_name: null,
    product: null,
    iban_tail: null,
    currency: "EUR",
    manual_kind: "broker_cash",
    in_expenses: false,
    owner_child_id: null,
    sync_interval_hours: 6,
    history_days: 90,
    last_synced_at: null,
    last_sync_status: null,
    last_sync_error: null,
    archived_at: null,
    transaction_count: 0,
    balance: {
      amount: "350.0000",
      currency: "EUR",
      balance_type: "manual",
      reference_date: null,
      source: "manual",
      captured_at: "2026-10-20T09:00:00Z",
    },
    ...overrides,
  };
}

/** A listing the search answers with. */
export function listingFixture(overrides: Partial<Listing> = {}): Listing {
  return {
    kind: "etf",
    name: "Global Index Fund",
    symbol: "GIX",
    exchange: "GER",
    exchange_name: "Xetra",
    currency: "EUR",
    isin: null,
    yahoo_symbol: "GIX.DE",
    av_symbol: null,
    coingecko_id: null,
    ...overrides,
  };
}

/** An entry as History lists it: a priced buy of 2 at Broker One by default. */
export function entryFixture(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    holding_id: "h-1",
    account_id: "a-broker",
    account_name: "Broker One",
    instrument_id: "i-gix",
    owner_child_id: null,
    day: "2026-10-23",
    type: "buy",
    units: "2.0000000000",
    price: "100.0000000000",
    fees: "1.0000",
    cash_amount: "-201.0000",
    cash_currency: "EUR",
    source: "manual",
    note: null,
    created_at: "2026-10-23T10:00:00Z",
    ...overrides,
  };
}

/** A buy or a sale as `GET /investments/entries/recent` lists it: with its instrument. */
export function recentFixture(
  overrides: Partial<RecentEntry> = {},
): RecentEntry {
  return {
    ...entryFixture(),
    instrument: lineFixture().instrument,
    ...overrides,
  };
}
