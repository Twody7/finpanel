import { useCategories } from "@/features/categories/useCategories";
import { CardRow } from "@/shared/ui/Card";
import { useSummary } from "../api";
import { ComparisonCard } from "./ComparisonCard";
import { MonthBars } from "./MonthBars";
import { UsualCard } from "./UsualCard";
import { useLastTwelve } from "./useLastTwelve";

/**
 * One month: where its money went, and how it compares with the same month last year. The
 * twelve-month picture lives on the Dashboard; the bars take its colour key, so a category
 * looks the same on both.
 */
export function OverviewTab({ month }: { month: string }) {
  const categories = useCategories(true).data ?? [];
  const summary = useSummary(month);
  const twelve = useLastTwelve(categories);
  return (
    <CardRow>
      {/* Held back until the colour key is known, so the bars don't change colour. */}
      {summary.data && !twelve.isPending && (
        <MonthBars
          month={month}
          summary={summary.data}
          categories={categories}
          colour={twelve.series.colour}
        />
      )}
      <ComparisonCard month={month} />
      {/* What is unusual about the month, across the full width beneath. */}
      {summary.data && !twelve.isPending && (
        <div className="xl:col-span-2">
          <UsualCard
            month={month}
            summary={summary.data}
            categories={categories}
            colour={twelve.series.colour}
          />
        </div>
      )}
    </CardRow>
  );
}
