import type { Category } from "@/features/categories/useCategories";
import { useYear } from "../api";
import { currentMonth, yearOf } from "../month";
import { lastTwelveMonths, yearSeries } from "./chartData";

/**
 * The last twelve months, up to and including the running one, with their category colour
 * key. Twelve months back crosses into last year for every month but December, so it reads
 * both years. The Dashboard and the Overview share it (and its cached queries), so a category
 * has the same colour on both.
 */
export function useLastTwelve(categories: Category[]) {
  const month = currentMonth();
  const thisYear = useYear(yearOf(month));
  const lastYear = useYear(yearOf(month) - 1);
  const months = lastTwelveMonths(
    [...(lastYear.data?.months ?? []), ...(thisYear.data?.months ?? [])],
    month,
  );
  return {
    month,
    months,
    series: yearSeries(months, categories),
    currency: thisYear.data?.currency ?? lastYear.data?.currency,
    isPending: thisYear.isPending || lastYear.isPending,
  };
}
