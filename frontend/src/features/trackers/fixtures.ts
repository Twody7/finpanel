import type { Category } from "@/features/categories/useCategories";
import type { Tracker, TrackerFigures } from "./api";

// Invented names and amounts only.

export const tracker = (o: Partial<Tracker> = {}): Tracker => ({
  id: "tr-pottery",
  name: "Pottery stall",
  kind: "both",
  follow_by: "time",
  income_counted_in: null,
  spending_counted_in: null,
  sort_order: 0,
  archived_at: null,
  category_count: 2,
  account_ids: ["a-pottery"],
  in_use: true,
  undated: 0,
  ...o,
});

const trackerCat = (
  id: string,
  name: string,
  emoji: string,
  kind: "expense" | "income",
  sort: number,
  trackerId = "tr-pottery",
): Category => ({
  id,
  name,
  emoji,
  kind,
  is_utility: false,
  unit: null,
  sort_order: sort,
  archived_at: null,
  tracker_id: trackerId,
  in_use: false,
});

/** Pottery stall's categories, plus one of Cabin build's, as `include_trackers` lists them. */
export const TRACKER_CATEGORIES: Category[] = [
  trackerCat("c-sales", "Sales", "🏺", "income", 0),
  trackerCat("c-clay", "Clay", "🧱", "expense", 1),
  trackerCat("c-timber", "Timber", "🪵", "expense", 0, "tr-cabin"),
];

/** Pottery stall's own bank account, out of Expenses. */
export const POTTERY_ACCOUNT = {
  id: "a-pottery",
  kind: "bank",
  display_name: "Pottery account",
  currency: "EUR",
  manual_kind: null,
  last_synced_at: "2025-09-30T07:00:00Z",
  archived_at: null,
  in_expenses: false,
  tracker_id: "tr-pottery",
};

/** The everyday account Expenses shows. */
export const EVERYDAY_ACCOUNT = {
  id: "a-everyday",
  kind: "bank",
  display_name: "Everyday",
  currency: "EUR",
  manual_kind: null,
  last_synced_at: "2025-09-30T07:00:00Z",
  archived_at: null,
  in_expenses: true,
  tracker_id: null,
};

/** Cabin build's own account: never offered on Pottery stall's page. */
export const CABIN_ACCOUNT = {
  ...POTTERY_ACCOUNT,
  id: "a-cabin",
  display_name: "Cabin fund",
  kind: "manual",
  in_expenses: true,
  tracker_id: "tr-cabin",
};

export const figures = (o: Partial<TrackerFigures> = {}): TrackerFigures => ({
  kind: "both",
  follow_by: "time",
  period: "all",
  years: [2024, 2025],
  first_month: "2024-03",
  granularity: "month",
  money_in: "940.0000",
  money_out: "311.5400",
  result: "628.4600",
  series: [
    { slot: "2024-03", money_in: "400.0000", money_out: "100.0000" },
    { slot: "2024-04", money_in: "540.0000", money_out: "211.5400" },
  ],
  pending_total: "0.0000",
  other_currency: 0,
  undated: 0,
  by_category: [],
  ...o,
});

/** `n` monthly slots from `first` ("YYYY-MM"), each with a little money in and out. */
export function monthSlots(first: string, n: number) {
  const y = Number(first.slice(0, 4));
  const m = Number(first.slice(5, 7)) - 1;
  return Array.from({ length: n }, (_, i) => {
    const at = y * 12 + m + i;
    const slot = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
    return { slot, money_in: "10.0000", money_out: "5.0000" };
  });
}
