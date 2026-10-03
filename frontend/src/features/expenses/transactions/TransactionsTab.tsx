import { useEffect, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CalendarX2, Landmark, RefreshCw, Tags } from "lucide-react";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useCategories } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale, formatRelative } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { buttonClass } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { useCounts, useSummary } from "../api";
import { addMonths, currentMonth, maxMonth, monthName } from "../month";
import type { ExpensesSearch, ExpensesView } from "../search";
import { SummaryCard } from "./SummaryCard";
import { TriageTable } from "./TriageTable";

const secondaryLink = "text-sm link";

export function TransactionsTab({ month }: { month: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const summary = useSummary(month);
  const counts = useCounts(month);
  const accountsQuery = useAccounts();
  const categoriesQuery = useCategories();
  const accounts = (accountsQuery.data ?? []).filter((a) => !a.archived_at);
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ExpensesSearch;
  // Land on what needs doing: the To sort view while anything is left, else everything.
  // Decided once, when the counts arrive, and written to the URL: sorting the last row must
  // not flip the view out from under the person.
  const landing: ExpensesView | undefined = counts.data
    ? counts.data.triage > 0
      ? "triage"
      : "all"
    : undefined;
  useEffect(() => {
    if (!search.view && landing) {
      void navigate({
        to: ".",
        search: (prev: ExpensesSearch) => ({ ...prev, view: landing }),
        replace: true,
      });
    }
  }, [search.view, landing, navigate]);
  const view: ExpensesView = search.view ?? landing ?? "all";
  // Same ceiling as the month switcher's disabled arrow.
  const overall = useCounts();
  const max = maxMonth(
    currentMonth(),
    overall.data?.latest_unsorted_month,
    search.month,
  );

  // What stands in for the table, in the order a household would fix it: no bank, no
  // categories, a bank that has not synced yet, a month with nothing in it.
  let empty: ReactNode = null;
  const hasEntries = (counts.data?.all ?? 0) > 0;
  // Existing history is never hidden behind a setup prompt (e.g. every account archived).
  if (accountsQuery.data && accounts.length === 0 && !hasEntries) {
    empty = (
      <EmptyState
        titleAs="h2"
        icon={<Landmark />}
        title={t("expenses.empty.noAccounts")}
        action={
          <div className="flex flex-col items-center gap-2">
            <Link
              to="/admin/{-$tab}"
              params={{ tab: "accounts" }}
              className={buttonClass("primary")}
            >
              {t("expenses.empty.connect")}
            </Link>
            <Link
              to="/expenses/{-$tab}"
              params={{ tab: "import" }}
              className={secondaryLink}
            >
              {t("expenses.empty.orImport")}
            </Link>
          </div>
        }
      />
    );
  } else if (
    categoriesQuery.data &&
    categoriesQuery.data.length === 0 &&
    !hasEntries
  ) {
    empty = (
      <EmptyState
        titleAs="h2"
        icon={<Tags />}
        title={t("expenses.empty.noCategories")}
        action={
          <Link
            to="/admin/{-$tab}"
            params={{ tab: "categories" }}
            className={buttonClass("primary")}
          >
            {t("expenses.empty.manageCategories")}
          </Link>
        }
      />
    );
  } else if (counts.data && counts.data.all === 0 && accounts.length > 0) {
    const banks = accounts.filter((a) => a.kind === "bank");
    const synced = accounts
      .map((a) => a.last_synced_at)
      .filter((v): v is string => v !== null)
      .sort()
      .at(-1);
    if (banks.length > 0 && banks.every((a) => a.last_synced_at === null)) {
      empty = (
        <EmptyState
          titleAs="h2"
          icon={<RefreshCw />}
          title={t("expenses.empty.firstSync")}
          body={t("expenses.empty.firstSyncBody")}
          action={
            <Link
              to="/admin/{-$tab}"
              params={{ tab: "accounts" }}
              // Nothing is wrong and nothing has to be done: the sync will come on its own.
              className={buttonClass("secondary")}
            >
              {t("expenses.empty.goToAccounts")}
            </Link>
          }
        />
      );
    } else {
      empty = (
        <EmptyState
          titleAs="h2"
          icon={<CalendarX2 />}
          title={t("expenses.empty.noEntries", {
            month: monthName(month, displayLocale(i18n.language, locale)),
          })}
          body={
            synced
              ? t("expenses.empty.lastSynced", {
                  when: formatRelative(synced, i18n.language),
                })
              : undefined
          }
        />
      );
    }
  }
  const loading = accountsQuery.isPending || categoriesQuery.isPending;

  return (
    <div className="flex flex-col gap-4">
      {summary.data && !empty && <SummaryCard summary={summary.data} />}
      {/* Card-shaped placeholders for a slow first load; a fast one shows no flash. */}
      {summary.isPending && !empty && (
        <Delayed>
          <div
            data-testid="summary-skeleton"
            aria-hidden="true"
            className="h-36 animate-pulse rounded-lg bg-surface-subtle"
          />
        </Delayed>
      )}
      {empty}
      {(counts.isPending || loading) && !empty && (
        <Delayed>
          <Card>
            <TableSkeleton rows={6} />
          </Card>
        </Delayed>
      )}
      {counts.isError && (
        <Alert tone="danger" role="alert">
          {errorMessage(counts.error, t)}
        </Alert>
      )}
      {counts.data && !empty && !loading && (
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
          onMonthStep={(delta) => {
            const next = addMonths(month, delta);
            if (next > max) return;
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({
                ...prev,
                month: next,
              }),
            });
          }}
        />
      )}
    </div>
  );
}
