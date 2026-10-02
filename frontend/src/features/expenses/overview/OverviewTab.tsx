import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "../api";
import { yearOf } from "../month";
import { ComparisonCard } from "./ComparisonCard";
import { MonthBars } from "./MonthBars";
import { YearColumns } from "./YearColumns";
import { YearTable } from "./YearTable";

export function OverviewTab({ month }: { month: string }) {
  const categories = useCategories(true).data ?? [];
  const summary = useSummary(month);
  const year = useYear(yearOf(month));
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      {summary.data && (
        <MonthBars
          month={month}
          summary={summary.data}
          categories={categories}
        />
      )}
      <ComparisonCard month={month} />
      {year.data && <YearColumns year={year.data} categories={categories} />}
      {year.data && <YearTable year={year.data} categories={categories} />}
    </div>
  );
}
