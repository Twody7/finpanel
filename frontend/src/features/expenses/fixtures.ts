import type { Category } from "@/features/categories/useCategories";
import type {
  BillLinkOut,
  BillLinkUndo,
  Counts,
  PlannedBill,
  Summary,
  Txn,
  TxnPage,
  Year,
} from "./api";

let n = 0;
export const id = (prefix = "id") => `${prefix}-${++n}`;

const cat = (
  id: string,
  name: string,
  emoji: string,
  kind: "expense" | "income",
  sort: number,
  archived = false,
): Category => ({
  id,
  name,
  emoji,
  kind,
  is_utility: false,
  unit: null,
  sort_order: sort,
  archived_at: archived ? "2026-01-01T00:00:00Z" : null,
  tracker_id: null,
  in_use: false,
});

export const CATEGORIES: Category[] = [
  cat("c-food", "Food", "🍽️", "expense", 0),
  cat("c-rent", "Rent", "🏠", "expense", 1),
  cat("c-health", "Health", "❤️‍🩹", "expense", 2),
  cat("c-child", "Child health", "🩺", "expense", 3),
  cat("c-salary", "Salary", "💼", "income", 4),
  cat("c-old", "Old", "🗑️", "expense", 5, true),
];

export const txn = (o: Partial<Txn> = {}): Txn => ({
  id: id("t"),
  account_id: "a-cgd",
  account_name: "CGD",
  effective_date: "2026-09-27",
  booking_date: "2026-09-27",
  amount: "-42.1000",
  currency: "EUR",
  status: "booked",
  description: "Corner Grocer",
  counterparty_name: "Corner Grocer",
  remittance_information: "COMPRA 4421 CORNER GROCER",
  classification: null,
  category_id: null,
  triage_source: null,
  rule: null,
  shortlist: [],
  transfer_peer: null,
  possible_transfer: null,
  counts_in_month: "2026-09",
  counts_in_source: null,
  counted_elsewhere: false,
  source: "bank",
  // Empty: no search control on a row unless a test gives it something to search for.
  search_text: "",
  date_known: true,
  ...o,
});

export const page = (items: Txn[], o: Partial<TxnPage> = {}): TxnPage => ({
  items,
  total: items.length,
  start_index: 0,
  next_cursor: null,
  prev_cursor: null,
  ...o,
});

export const counts = (o: Partial<Counts> = {}): Counts => ({
  triage: 0,
  rule: 0,
  all: 0,
  latest_unsorted_month: null,
  ...o,
});

export const summary = (o: Partial<Summary> = {}): Summary => ({
  month: "2026-09",
  source: "live",
  currency: "EUR",
  spent: "0.0000",
  income: "0.0000",
  net: "0.0000",
  categories: [],
  booked: 0,
  sorted: 0,
  unsorted: 0,
  unsorted_out_total: "0.0000",
  pending_count: 0,
  pending_total: "0.0000",
  other_currency: 0,
  ...o,
});

export const year = (o: Partial<Year> = {}): Year => ({
  year: 2026,
  currency: "EUR",
  months: Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, "0")}`,
    source: "empty" as const,
    spent: "0.0000",
    income: "0.0000",
    net: "0.0000",
    categories: [],
    sorted_count: 0,
    transaction_count: 0,
    unsorted_out_total: "0.0000",
  })),
  ...o,
});

/** One synced bank account: with it, a month with entries shows the table, not an empty state. */
export const SYNCED_ACCOUNT = {
  id: "a-cgd",
  kind: "bank",
  display_name: "CGD",
  currency: "EUR",
  last_synced_at: "2026-09-30T07:00:00Z",
  archived_at: null,
  in_expenses: true,
};

/** A yearly bill added by hand, not yet linked to a payment. Invented. */
export const BILL: PlannedBill = {
  id: "b-car",
  label: "Car insurance",
  amount: "480.00",
  currency: "EUR",
  schedule: { frequency: "yearly", due_month: 3, months: null },
};

/** The payment that settles BILL: booked money out, still to categorise. */
export const billPayment = (o: Partial<Txn> = {}): Txn =>
  txn({
    id: "t-ins",
    effective_date: "2026-03-12",
    booking_date: "2026-03-12",
    amount: "-487.3000",
    description: "INSURER EXAMPLE SA",
    counterparty_name: "INSURER EXAMPLE SA",
    remittance_information: "POLICY 0042",
    counts_in_month: "2026-03",
    ...o,
  });

/** What linking BILL answers: the rule it became, and the snapshot Undo sends back. */
export const linkOut = (
  o: { undo?: BillLinkUndo | null; applied_ids?: string[] } = {},
): BillLinkOut => ({
  saved: {
    rule: {
      id: BILL.id,
      pattern: "insurer example sa",
      action: "categorise",
      category_ids: ["c-health"],
      is_recurring: true,
      enabled: true,
      paused: false,
      matched_this_year: 1,
      matched_year: 2026,
      last_match: "2026-03-12",
      created_at: "2026-03-01T00:00:00Z",
      month_shift: { months_earlier: 0, next_month_from_day: null },
      label: BILL.label,
      schedule: BILL.schedule,
    },
    applied: o.applied_ids?.length ?? 0,
    adopted: 0,
    applied_ids: o.applied_ids ?? [],
    years: [],
  },
  undo:
    o.undo === undefined
      ? {
          bill: {
            id: BILL.id,
            pattern: null,
            label: BILL.label,
            is_recurring: true,
            enabled: true,
            schedule: BILL.schedule,
            category_ids: [],
            month_shift: { months_earlier: 0, next_month_from_day: null },
            amount: null,
            planned_amount: "480.00",
            planned_currency: "EUR",
          },
          merged_into: null,
          entries: [],
        }
      : o.undo,
});
