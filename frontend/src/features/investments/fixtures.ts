import type { Line, Overview } from "./api";

// Invented instruments, accounts and figures only. Decimals stay strings, as the API sends
// them: units and prices with ten decimals, money with two.

export function lineFixture(overrides: Partial<Line> = {}): Line {
  return {
    instrument: {
      id: "i-gix",
      kind: "etf",
      name: "Global Index Fund",
      symbol: "GIX",
      exchange: "Xetra",
      currency: "EUR",
      isin: null,
    },
    units: "12.0000000000",
    price: {
      amount: "100.0000000000",
      currency: "EUR",
      as_of: "2026-10-24T08:10:00Z",
      stale: false,
    },
    value: "1200.00",
    paid_vs_worth: { amount: "200.00", partial: false },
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
      currency: "EUR",
      isin: null,
    },
    units: "1.2040000000",
    price: {
      amount: "415.2800000000",
      currency: "EUR",
      as_of: "2026-10-24T08:10:00Z",
      stale: false,
    },
    value: "500.00",
    paid_vs_worth: null,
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
    since_month: {
      base_day: "2026-09-30",
      change: "50.00",
      pct: "3.03",
      added: "0.00",
    },
    since_year: {
      base_day: "2025-12-31",
      change: "300.00",
      pct: "21.43",
      added: "200.00",
    },
    paid_vs_worth: { amount: "200.00", partial: true },
    split: [
      { kind: "etf", value: "1200.00", pct: "70.59" },
      { kind: "crypto", value: "500.00", pct: "29.41" },
    ],
    groups: [
      { kind: "etf", value: "1200.00", lines: [lineFixture()] },
      { kind: "crypto", value: "500.00", lines: [coinLine()] },
    ],
    broker_cash: [
      {
        account_id: "a-broker",
        display_name: "Broker One",
        amount: "350.0000",
        currency: "EUR",
      },
    ],
    owned_accounts: [],
    accounts: [
      { account_id: "a-broker", value: "1200.00" },
      { account_id: "a-wallet", value: "412.61" },
      { account_id: "a-exchange", value: "87.39" },
    ],
    exchanges: [],
    ...overrides,
  };
}
