import { isMonth } from "./month";

export const EXPENSES_TABS = [
  "transactions",
  "overview",
  "rules",
  "import",
] as const;
export type ExpensesTab = (typeof EXPENSES_TABS)[number];
export type ExpensesView = "triage" | "rule" | "all";
export type ExpensesSearch = {
  month?: string;
  view?: ExpensesView;
  /** With `rule`: the rule's entries for this year rather than the month's (rule mode). */
  rule?: string;
  /** Rule mode's year; `rule` without one (an older link, the rule-saved toast) is this year. */
  year?: number;
  /** Only the entries of this category (a UUID): what a Paid figure elsewhere counts. */
  category?: string;
  /** Only "asc" is ever written: newest first is the default and leaves the URL alone. */
  order?: "asc";
};

export const isExpensesTab = (v: unknown): v is ExpensesTab =>
  typeof v === "string" && (EXPENSES_TABS as readonly string[]).includes(v);

const VIEWS: readonly string[] = ["triage", "rule", "all"];

// The API's bounds. A number, or its digits when the URL quoted it.
export const isYear = (v: unknown) => {
  const n = typeof v === "string" && /^\d{4}$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 2000 && n <= 2100;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Typed search params. Invalid values drop out rather than throwing, so a hand-edited URL still loads. */
export function validateExpensesSearch(
  search: Record<string, unknown>,
): ExpensesSearch {
  return {
    month: isMonth(search.month) ? search.month : undefined,
    view:
      typeof search.view === "string" && VIEWS.includes(search.view)
        ? (search.view as ExpensesView)
        : undefined,
    rule: typeof search.rule === "string" ? search.rule : undefined,
    year: isYear(search.year) ? Number(search.year) : undefined,
    category:
      typeof search.category === "string" && UUID.test(search.category)
        ? search.category
        : undefined,
    order: search.order === "asc" ? "asc" : undefined,
  };
}
