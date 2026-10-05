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
  rule?: string;
  /** Only "asc" is ever written: newest first is the default and leaves the URL alone. */
  order?: "asc";
};

export const isExpensesTab = (v: unknown): v is ExpensesTab =>
  typeof v === "string" && (EXPENSES_TABS as readonly string[]).includes(v);

const VIEWS: readonly string[] = ["triage", "rule", "all"];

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
    order: search.order === "asc" ? "asc" : undefined,
  };
}
