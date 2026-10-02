import { useSummary } from "../api";
import { SummaryCard } from "./SummaryCard";

export function TransactionsTab({ month }: { month: string }) {
  const summary = useSummary(month);
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      {summary.data && <SummaryCard summary={summary.data} />}
    </div>
  );
}
