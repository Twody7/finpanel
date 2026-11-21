import { isMonth } from "@/features/expenses/month";
import { isYear } from "@/features/expenses/search";

export type UtilitiesSearch = {
  /** The year every tab shows; missing is the current year. */
  year?: number;
  /** The summary's month ("YYYY-MM"); written only once the person moves it. */
  month?: string;
};

/** Typed search params. Invalid values drop out rather than throwing, so a hand-edited URL still loads. */
export function validateUtilitiesSearch(
  search: Record<string, unknown>,
): UtilitiesSearch {
  return {
    year: isYear(search.year) ? Number(search.year) : undefined,
    month: isMonth(search.month) ? search.month : undefined,
  };
}
