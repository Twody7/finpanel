import { useEffect } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  ChartBar,
  FileSpreadsheet,
  ListChecks,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { Card } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useCounts } from "./api";
import { ImportTab } from "./import/ImportTab";
import { MONTH_SWITCHER_BOX, MonthSwitcher } from "./MonthSwitcher";
import { RulesTab } from "./rules/RulesTab";
import { OverviewTab } from "./overview/OverviewTab";
import { currentMonth, maxMonth } from "./month";
import "./tour";
import { TransactionsTab } from "./transactions/TransactionsTab";
import {
  EXPENSES_TABS,
  isExpensesTab,
  type ExpensesSearch,
  type ExpensesTab,
} from "./search";

// Every tab or none: Rules wears the lightning rule-set rows carry in the table.
const TAB_ICONS: Record<ExpensesTab, LucideIcon> = {
  transactions: ListChecks,
  overview: ChartBar,
  rules: Zap,
  import: FileSpreadsheet,
};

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

  // Only Transactions and Overview read the month. Rule mode lists a rule's entries for a
  // year, so it has none either. The URL keeps `month` on every tab: coming back, or Back
  // from rule mode, returns there.
  const usesMonth =
    active === "transactions" ? !search.rule : active === "overview";

  function go(next: Partial<ExpensesSearch>, nextTab: ExpensesTab = active) {
    void navigate({
      to: "/expenses/{-$tab}",
      params: { tab: nextTab === "transactions" ? undefined : nextTab },
      search: (prev: ExpensesSearch) => ({ ...prev, ...next }),
    });
  }

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className={PAGE}>
      <PageHeader
        title={t("expenses.title")}
        actions={
          <>
            {!usesMonth ? (
              // Holds the header's height, so leaving rule mode moves nothing.
              <div
                aria-hidden="true"
                data-testid="month-slot-empty"
                className={MONTH_SWITCHER_BOX}
              />
            ) : month ? (
              <MonthSwitcher
                month={month}
                max={max}
                onChange={(m) => go({ month: m })}
                tour="expenses.month"
              />
            ) : (
              // Holds the switcher's place while the landing month loads, so nothing shifts.
              <div
                data-testid="month-placeholder"
                className={MONTH_SWITCHER_BOX}
              />
            )}
            <ShowMeAround />
          </>
        }
      />
      {/* Tabs and their panel stay together: the page's blocks are gap-6 apart, these are
          one block. */}
      <div className="flex flex-col gap-4">
        <Tabs
          tabs={EXPENSES_TABS.map((key) => ({
            key,
            label: t(`expenses.tabs.${key}`),
            tour: `expenses.${key}`,
            icon: (() => {
              const Icon = TAB_ICONS[key];
              return (
                <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              );
            })(),
          }))}
          value={active}
          // A tab is a place of its own: rule mode is left behind, the month kept.
          onChange={(key) =>
            go({ rule: undefined, year: undefined }, key as ExpensesTab)
          }
        />
        <div
          role="tabpanel"
          id={tabPanelId(active)}
          aria-labelledby={tabId(active)}
          tabIndex={0}
        >
          {month ? (
            <ExpensesTabBody tab={active} month={month} />
          ) : (
            <Delayed>
              <Card>
                <TableSkeleton rows={6} />
              </Card>
            </Delayed>
          )}
        </div>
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
