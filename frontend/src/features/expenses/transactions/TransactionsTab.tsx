import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useCounts, useSummary } from "../api";
import { addMonths } from "../month";
import type { ExpensesSearch, ExpensesView } from "../search";
import { SummaryCard } from "./SummaryCard";
import { TriageTable } from "./TriageTable";

export function TransactionsTab({ month }: { month: string }) {
  const summary = useSummary(month);
  const counts = useCounts(month);
  const accounts = useAccounts().data ?? [];
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ExpensesSearch;
  // Land on what needs doing: the To sort view while anything is left, else everything.
  const view: ExpensesView =
    search.view ?? ((counts.data?.triage ?? 0) > 0 ? "triage" : "all");
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      {summary.data && <SummaryCard summary={summary.data} />}
      {counts.data && (
        <TriageTable
          month={month}
          view={view}
          ruleId={search.rule}
          accounts={accounts.map((a) => ({
            id: a.id,
            display_name: a.display_name,
          }))}
          onViewChange={(next) =>
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({ ...prev, view: next }),
            })
          }
          onMonthStep={(delta) =>
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({
                ...prev,
                month: addMonths(month, delta),
              }),
            })
          }
        />
      )}
    </div>
  );
}
