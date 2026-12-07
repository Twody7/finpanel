import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  CalendarX2,
  EyeOff,
  FileSpreadsheet,
  Landmark,
  RefreshCw,
  Tags,
  ZapOff,
} from "lucide-react";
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
import { useCounts, useRules, useSummary } from "../api";
import { monthName } from "../month";
import type { ExpensesSearch, ExpensesView } from "../search";
import { AddEntryButton } from "./AddEntryButton";
import { BackToMonth } from "./RuleMode";
import { SummaryCard } from "./SummaryCard";
import { TriageTable } from "./TriageTable";
import { shownInExpenses } from "./useManualEntries";

const secondaryLink = "text-sm link";

/** An empty state's actions side by side, wrapping on a phone. */
const ACTIONS = "flex flex-wrap justify-center gap-2";

/** The month's entries, or a rule's for a year (rule mode) while the URL names a rule. */
export function TransactionsTab({ month }: { month: string }) {
  const search = useSearch({ strict: false }) as ExpensesSearch;
  return search.rule ? (
    <RuleEntries
      month={month}
      ruleId={search.rule}
      year={search.year ?? new Date().getFullYear()}
    />
  ) : (
    <MonthEntries month={month} />
  );
}

/** Newest first unless the URL says otherwise, flipped in place. */
function useOrder() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ExpensesSearch;
  return {
    oldestFirst: search.order === "asc",
    onOrderChange: (oldest: boolean) =>
      void navigate({
        to: ".",
        // A way of looking, not a place: no history entry per flip.
        replace: true,
        search: (prev: ExpensesSearch) => ({
          ...prev,
          order: oldest ? "asc" : undefined,
        }),
      }),
  };
}

/**
 * Rule mode: every entry the rule set in `year`, whatever month it counts in, the list its
 * "Matched this year" count counted. Nothing here describes a month: no summary, no views,
 * no Add transaction. Its Back (or the browser's) returns to `month`.
 */
function RuleEntries({
  month,
  ruleId,
  year,
}: {
  month: string;
  ruleId: string;
  year: number;
}) {
  const { t } = useTranslation();
  const rulesQuery = useRules();
  const accountsQuery = useAccounts();
  const categoriesQuery = useCategories();
  const order = useOrder();
  const rule = rulesQuery.data?.find((r) => r.id === ruleId);
  if (rulesQuery.isError)
    return (
      <div className="flex flex-col gap-3">
        <Alert tone="danger" role="alert">
          {errorMessage(rulesQuery.error, t)}
        </Alert>
        <div>
          <BackToMonth month={month} size="md" />
        </div>
      </div>
    );
  // Deleted since the link was made, or a hand-edited URL.
  if (rulesQuery.data && !rule)
    return (
      <EmptyState
        titleAs="h2"
        icon={<ZapOff />}
        title={t("expenses.ruleMode.gone")}
        action={<BackToMonth month={month} size="md" />}
      />
    );
  if (!rule || accountsQuery.isPending || categoriesQuery.isPending)
    return (
      <Delayed>
        <Card>
          <TableSkeleton rows={6} />
        </Card>
      </Delayed>
    );
  const shown = (accountsQuery.data ?? []).filter(shownInExpenses);
  return (
    <TriageTable
      // Another rule or year is another list: its filters and page start afresh.
      key={`${rule.id}:${year}`}
      month={month}
      ruleMode={{ rule, year }}
      view="all"
      {...order}
      accounts={shown.map((a) => ({
        id: a.id,
        display_name: a.display_name,
      }))}
      // No views in rule mode: every entry a rule set is categorised.
      onViewChange={() => {}}
    />
  );
}

function MonthEntries({ month }: { month: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const summary = useSummary(month);
  const counts = useCounts(month);
  const accountsQuery = useAccounts();
  const categoriesQuery = useCategories();
  const accounts = (accountsQuery.data ?? []).filter((a) => !a.archived_at);
  // Expenses shows only accounts shown in it (savings and investing usually aren't). The
  // server leaves the others' entries out of every list and total; this keeps them out of
  // the account filter and the first-sync check too.
  const shown = accounts.filter(shownInExpenses);
  // An entry added from an empty state: the button that opened the dialog leaves with that
  // state, so the table (or list) that replaces it puts the keyboard on the new entry. One
  // that counts in another month stays out of this one; its toast says where it went.
  const [added, setAdded] = useState<{ id: string; month: string }>();
  // With no table to hold it, a month that could take an entry offers Add transaction in the
  // state that stands in for the table. Secondary there: nothing in these states is primary.
  const add = shown.length > 0 && (
    <AddEntryButton
      month={month}
      onAdded={(entry) => {
        if (entry.counts_in_month === month) setAdded({ id: entry.id, month });
      }}
    />
  );
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ExpensesSearch;
  const order = useOrder();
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

  // What stands in for the table, in the order a household would fix it: no bank, no
  // categories, a bank that has not synced yet, a month with nothing in it.
  let empty: ReactNode = null;
  const hasEntries = (counts.data?.all ?? 0) > 0;
  // A month whose totals were imported has no transactions by design: its figures stand
  // above, and the note says where they came from (never "connect a bank").
  const importedMonth = summary.data?.source === "imported" && !hasEntries;
  if (importedMonth) {
    empty = (
      <EmptyState
        titleAs="h2"
        icon={<FileSpreadsheet />}
        title={t("expenses.empty.importedTitle", {
          month: monthName(month, displayLocale(i18n.language, locale)),
        })}
        body={t("expenses.empty.importedBody")}
        action={
          <div className={ACTIONS}>
            <Link
              to="/expenses/{-$tab}"
              params={{ tab: "overview" }}
              search={(prev: ExpensesSearch) => ({ ...prev, month })}
              className={buttonClass("secondary")}
            >
              {t("expenses.empty.importedAction")}
            </Link>
            {add}
          </div>
        }
      />
    );
  } else if (accountsQuery.data && accounts.length === 0 && !hasEntries) {
    empty = (
      <EmptyState
        titleAs="h2"
        icon={<Landmark />}
        title={t("expenses.empty.noAccounts")}
        action={
          <div
            data-tour="expenses.empty"
            className="flex flex-col items-center gap-2"
          >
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
  } else if (accountsQuery.data && shown.length === 0 && !hasEntries) {
    empty = (
      <EmptyState
        titleAs="h2"
        icon={<EyeOff />}
        title={t("expenses.empty.noneShown")}
        body={t("expenses.empty.noneShownBody")}
        action={
          <Link
            to="/admin/{-$tab}"
            params={{ tab: "accounts" }}
            className={buttonClass("primary")}
          >
            {t("expenses.empty.goToAccounts")}
          </Link>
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
  } else if (counts.data && counts.data.all === 0 && shown.length > 0) {
    const banks = shown.filter((a) => a.kind === "bank");
    const synced = shown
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
            <div className={ACTIONS}>
              <Link
                to="/admin/{-$tab}"
                params={{ tab: "accounts" }}
                // Nothing is wrong and nothing has to be done: the sync will come on its own.
                className={buttonClass("secondary")}
              >
                {t("expenses.empty.goToAccounts")}
              </Link>
              {add}
            </div>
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
            // Nothing here comes from a bank: what will appear is what the household adds.
            banks.length === 0
              ? t("expenses.empty.manualOnly")
              : synced
                ? t("expenses.empty.lastSynced", {
                    when: formatRelative(synced, i18n.language),
                  })
                : undefined
          }
          action={add}
        />
      );
    }
  }
  const loading = accountsQuery.isPending || categoriesQuery.isPending;

  return (
    <div className="flex flex-col gap-4">
      {summary.data && (!empty || importedMonth) && (
        <SummaryCard summary={summary.data} />
      )}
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
          focusEntry={added?.month === month ? added.id : undefined}
          onEntryFocused={() => setAdded(undefined)}
          view={view}
          {...order}
          category={search.category}
          // Kept in the URL, like the view, so a reload keeps the filter; none drops it.
          onCategoryChange={(category) =>
            void navigate({
              to: ".",
              replace: true,
              search: (prev: ExpensesSearch) => ({ ...prev, category }),
            })
          }
          accounts={shown.map((a) => ({
            id: a.id,
            display_name: a.display_name,
          }))}
          onViewChange={(next) =>
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({ ...prev, view: next }),
            })
          }
        />
      )}
    </div>
  );
}
