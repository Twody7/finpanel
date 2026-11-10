import type { HistoryPoint, Item, NetWorth } from "./api";

// Invented figures and names only. Money stays a string, as the API sends it.

export function netWorthFixture(overrides: Partial<NetWorth> = {}): NetWorth {
  return {
    currency: "EUR",
    as_of: "2026-11-10",
    total: "412345.6700",
    liquid: "98765.4300",
    cash: "45210.0000",
    investments: "53555.4300",
    owned: "350000.0000",
    owned_liquid: "0.0000",
    owed: "36420.0000",
    since_month_end: {
      base_day: "2026-10-31",
      total: "2100.0000",
      liquid: "-350.5000",
      total_pct: "0.51",
      liquid_pct: "-0.35",
    },
    since_year_end: {
      base_day: "2025-12-31",
      total: "-1050.0000",
      liquid: "0.0000",
      total_pct: "-0.25",
      liquid_pct: "0.00",
    },
    left_out: [],
    has_data: true,
    ...overrides,
  };
}

/** A household with nothing counted: no balance, no holding, no item. */
export const emptyNetWorth = (): NetWorth =>
  netWorthFixture({
    total: "0.0000",
    liquid: "0.0000",
    cash: "0.0000",
    investments: "0.0000",
    owned: "0.0000",
    owed: "0.0000",
    since_month_end: null,
    since_year_end: null,
    has_data: false,
  });

/** Month ends from August to October, October closed, then today. */
export function historyFixture(): HistoryPoint[] {
  return [
    {
      day: "2026-08-31",
      total: "401000.0000",
      liquid: "90000.0000",
      closed: true,
    },
    {
      day: "2026-09-30",
      total: "405500.0000",
      liquid: "95250.0000",
      closed: true,
    },
    {
      day: "2026-10-31",
      total: "410245.6700",
      liquid: "99115.9300",
      closed: false,
    },
    {
      day: "2026-11-10",
      total: "412345.6700",
      liquid: "98765.4300",
      closed: false,
    },
  ];
}

export function itemFixture(overrides: Partial<Item> = {}): Item {
  return {
    id: "item-flat",
    name: "Hillside flat",
    kind: "property",
    side: "owned",
    currency: "EUR",
    liquid: false,
    value: "350000.0000",
    value_day: "2026-11-10",
    since: "2019-04-01",
    ...overrides,
  };
}
