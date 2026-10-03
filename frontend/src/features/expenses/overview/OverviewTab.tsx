import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "../api";
import { yearOf } from "../month";
import { yearSeries } from "./chartData";
import { ComparisonCard } from "./ComparisonCard";
import { MonthBars } from "./MonthBars";
import { YearColumns } from "./YearColumns";
import { YearTable } from "./YearTable";

export function OverviewTab({ month }: { month: string }) {
  const categories = useCategories(true).data ?? [];
  const summary = useSummary(month);
  const year = useYear(yearOf(month));
  // One colour key for the whole page, computed once from the year.
  const series = year.data ? yearSeries(year.data, categories) : null;
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
      {summary.data && !year.isPending && (
        <MonthBars
          month={month}
          summary={summary.data}
          categories={categories}
          colour={series?.colour}
        />
      )}
      <ComparisonCard month={month} />
      {year.data && series && (
        <YearColumns year={year.data} categories={categories} series={series} />
      )}
      {year.data && series && (
        <YearTable year={year.data} categories={categories} series={series} />
      )}
    </div>
  );
}
