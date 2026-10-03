import { useEffect } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { Delayed } from "@/shared/ui/Delayed";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useCounts } from "./api";
import { ImportTab } from "./import/ImportTab";
import { MonthSwitcher } from "./MonthSwitcher";
import { RulesTab } from "./rules/RulesTab";
import { OverviewTab } from "./overview/OverviewTab";
import { currentMonth, maxMonth } from "./month";
import { TransactionsTab } from "./transactions/TransactionsTab";
import {
  EXPENSES_TABS,
  isExpensesTab,
  type ExpensesSearch,
  type ExpensesTab,
} from "./search";

export function ExpensesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const search = useSearch({ strict: false }) as ExpensesSearch;
  const active: ExpensesTab = isExpensesTab(tab) ? tab : "transactions";
  const overall = useCounts();
  useDocumentTitle(`${t("expenses.title")} · ${t(`expenses.tabs.${active}`)}`);

  // Without a month in the URL, land on the most recent month that still has entries to
  // sort — on 2 October that is September, the month the household came to finish.
  const landing = overall.data?.latest_unsorted_month ?? currentMonth();
  const month = search.month ?? (overall.isPending ? undefined : landing);
  useEffect(() => {
    if (!search.month && month) {
      void navigate({
        to: ".",
        search: (prev: ExpensesSearch) => ({ ...prev, month }),
        replace: true,
      });
    }
  }, [search.month, month, navigate]);
  // Value-dated entries can sit in a month after this one; never strand them behind a
  // disabled arrow.
  const max = maxMonth(
    currentMonth(),
    overall.data?.latest_unsorted_month,
    search.month,
  );

  function go(next: Partial<ExpensesSearch>, nextTab: ExpensesTab = active) {
    void navigate({
      to: "/expenses/{-$tab}",
      params: { tab: nextTab === "transactions" ? undefined : nextTab },
      search: (prev: ExpensesSearch) => ({ ...prev, ...next }),
    });
  }

  return (
    // Same shell as AdminPage: capped and left-aligned so content stays next to the sidebar.
    <section className="flex w-full max-w-7xl flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t("expenses.title")}</h1>
        {month ? (
          <MonthSwitcher
            month={month}
            max={max}
            onChange={(m) => go({ month: m })}
          />
        ) : (
          // Holds the switcher's place while the landing month loads, so nothing shifts.
          <div data-testid="month-placeholder" className="h-8 min-w-40" />
        )}
      </div>
      <Tabs
        tabs={EXPENSES_TABS.map((key) => ({
          key,
          label: t(`expenses.tabs.${key}`),
        }))}
        value={active}
        onChange={(key) => go({}, key as ExpensesTab)}
      />
      <div
        role="tabpanel"
        id={tabPanelId(active)}
        aria-labelledby={tabId(active)}
        tabIndex={0}
        className="outline-none"
      >
        {month ? (
          <ExpensesTabBody tab={active} month={month} />
        ) : (
          <Delayed>
            <div className="rounded-lg bg-surface-muted p-4">
              <TableSkeleton rows={6} />
            </div>
          </Delayed>
        )}
      </div>
    </section>
  );
}

function ExpensesTabBody({ tab, month }: { tab: ExpensesTab; month: string }) {
  if (tab === "transactions") return <TransactionsTab month={month} />;
  if (tab === "overview") return <OverviewTab month={month} />;
  if (tab === "rules") return <RulesTab month={month} />;
  return <ImportTab />;
}
