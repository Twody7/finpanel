import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Layers, Plus, Settings2 } from "lucide-react";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useCategories } from "@/features/categories/useCategories";
import { ManualEntryDialog } from "@/features/expenses/transactions/ManualEntryDialog";
import { currentMonth } from "@/features/expenses/month";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button, buttonClass } from "@/shared/ui/Button";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { iconButtonClass } from "@/shared/ui/IconButton";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/Skeleton";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { Tooltip } from "@/shared/ui/Tooltip";
import {
  readTrackerPeriod,
  useTrackerFigures,
  writeTrackerPeriod,
  type Tracker,
  type TrackerPeriod,
} from "./api";
import { FiguresCard } from "./FiguresCard";
import { PeriodControl } from "./PeriodControl";
import type { TrackersSearch } from "./search";
import { TrackerEntries } from "./TrackerEntries";

/** The ⚙ beside the period: the tracker's settings, in Admin → Trackers. */
export function EditTrackerLink({ tracker }: { tracker: Tracker }) {
  const { t } = useTranslation();
  return (
    <Tooltip label={t("trackers.editTip")} side="top">
      <Link
        to="/admin/{-$tab}"
        params={{ tab: "trackers" }}
        search={{ tracker: tracker.id }}
        aria-label={t("trackers.edit", { name: tracker.name })}
        // The square's own look: a button's px-4 would squeeze the icon to 6px.
        className={iconButtonClass("md", "secondary")}
      >
        <Settings2 aria-hidden="true" className="h-4 w-4" />
      </Link>
    </Tooltip>
  );
}

/**
 * One tracker's page (UX §2, owner choices 2 and 5): its name and period, its figures and
 * chart, then its entries, stacked at every width. The period is kept in the URL and, per
 * tracker, in this browser; a year that no longer has entries falls back to All time.
 */
export function TrackerPage({ tracker }: { tracker: Tracker }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as TrackersSearch;
  useDocumentTitle(t("trackers.docTitle", { name: tracker.name }));
  const id = tracker.id;
  const [stored] = useState(() => readTrackerPeriod(id));
  const period: TrackerPeriod = search.period ?? stored ?? "all";
  const figures = useTrackerFigures(id, period);
  const data = figures.data;
  const currency = useHousehold().data?.base_currency;

  const setPeriod = useCallback(
    (next: TrackerPeriod) => {
      writeTrackerPeriod(id, next);
      void navigate({
        to: "/trackers/{-$tab}",
        params: { tab: id },
        search: (prev: TrackersSearch) => ({ ...prev, period: next }),
        replace: true,
      });
    },
    [id, navigate],
  );
  // By name, not relative: an added entry's toast can outlive the page.
  const showYear = useCallback(
    (year: number) => {
      writeTrackerPeriod(id, year);
      void navigate({
        to: "/trackers/{-$tab}",
        params: { tab: id },
        search: { period: year },
      });
    },
    [id, navigate],
  );
  const setCategory = useCallback(
    (category: string | undefined) =>
      void navigate({
        to: "/trackers/{-$tab}",
        params: { tab: id },
        search: (prev: TrackersSearch) => ({ ...prev, category }),
        replace: true,
      }),
    [id, navigate],
  );

  // A stored or linked year with no entries any more: All time.
  const settled = !!data && !figures.isPlaceholderData;
  const stale =
    settled && period !== "all" && !data.years.includes(period as number);
  useEffect(() => {
    if (stale) setPeriod("all");
  }, [stale, setPeriod]);

  const noEntries = !!data && data.years.length === 0;
  const failed = figures.isError && !data;
  const busy = figures.isPlaceholderData || stale;
  const control = data && !noEntries && (
    <PeriodControl
      years={data.years}
      value={stale ? "all" : period}
      onChange={setPeriod}
    />
  );

  return (
    <div className={PAGE}>
      <PageHeader
        title={tracker.name}
        actions={
          <>
            {figures.isPending && (
              <Delayed>
                <Skeleton className="h-10 w-64 rounded-md" />
              </Delayed>
            )}
            {control}
            <EditTrackerLink tracker={tracker} />
          </>
        }
      />
      {figures.isPending || (data && !currency) ? (
        <PageSkeleton />
      ) : failed ? (
        <Alert tone="danger" role="alert">
          {errorMessage(figures.error, t)}
        </Alert>
      ) : noEntries ? (
        <NothingYet tracker={tracker} onShowYear={showYear} />
      ) : data && currency ? (
        <>
          <FiguresCard
            name={tracker.name}
            figures={data}
            currency={currency}
            busy={busy}
          />
          <TrackerEntries
            tracker={tracker}
            period={stale ? "all" : period}
            category={search.category}
            onCategoryChange={setCategory}
            onShowYear={showYear}
          />
        </>
      ) : null}
    </div>
  );
}

/** The first load's outline: the chart card at its fixed height, the list's rows. */
function PageSkeleton() {
  return (
    <Delayed>
      <div aria-busy="true" className="flex flex-col gap-6">
        <div className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}>
          <Skeleton className="h-5 w-24" />
          <div className="flex flex-col gap-1">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-36" />
          </div>
          <Skeleton className="h-64 rounded-md" />
        </div>
        <div className={`${CARD} px-4 py-3`}>
          <TableSkeleton rows={6} />
        </div>
      </div>
    </Delayed>
  );
}

/**
 * A tracker with no entries at all (UX §2.7.1): what will show here and how, with the one
 * next step: add a transaction, or give it categories or an account in Admin.
 */
function NothingYet({
  tracker,
  onShowYear,
}: {
  tracker: Tracker;
  onShowYear: (year: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  const accounts = useAccounts().data;
  const categoryData = useCategories(true, { includeTrackers: true }).data;
  const categories = useMemo(
    () => (categoryData ?? []).filter((c) => c.tracker_id === tracker.id),
    [categoryData, tracker.id],
  );
  const [adding, setAdding] = useState(false);
  const own = (accounts ?? [])
    .filter((a) => tracker.account_ids.includes(a.id) && !a.archived_at)
    .map((a) => a.display_name);
  const hasAccounts = tracker.account_ids.length > 0;
  const canAdd = hasAccounts || tracker.category_count > 0;
  const body = hasAccounts
    ? own.length
      ? t("trackers.empty.ownAccounts", {
          accounts: new Intl.ListFormat(vocab, {
            style: "long",
            type: "conjunction",
          }).format(own),
        })
      : undefined
    : tracker.category_count > 0
      ? t("trackers.empty.categoriesOnly", { name: tracker.name })
      : t("trackers.empty.nothing", { name: tracker.name });
  return (
    <>
      <EmptyState
        icon={<Layers />}
        title={t("trackers.empty.title", { name: tracker.name })}
        body={body}
        action={
          canAdd ? (
            <Button
              icon={<Plus aria-hidden="true" className="h-4 w-4" />}
              onClick={() => setAdding(true)}
            >
              {t("expenses.manual.add")}
            </Button>
          ) : (
            <Link
              to="/admin/{-$tab}"
              params={{ tab: "trackers" }}
              search={{ tracker: tracker.id }}
              className={buttonClass("primary")}
            >
              {t("trackers.empty.setUp")}
            </Link>
          )
        }
      />
      {adding && (
        <ManualEntryDialog
          month={currentMonth()}
          tracker={{
            id: tracker.id,
            name: tracker.name,
            kind: tracker.kind,
            ownAccountIds: tracker.account_ids,
            categories,
            showYear: onShowYear,
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}
