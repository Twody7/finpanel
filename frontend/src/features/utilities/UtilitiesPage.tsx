import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Gauge, Upload } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useYear } from "@/features/expenses/api";
import { yearOf } from "@/features/expenses/month";
import { errorMessage } from "@/shared/api/errorMessage";
import { useContentAtLeast } from "@/shared/contentWidth";
import { Alert } from "@/shared/ui/Alert";
import { Button, buttonClass } from "@/shared/ui/Button";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useUtilities, type UtilityOut } from "./api";
import { ImportDialog } from "./import/ImportDialog";
import { defaultMonth } from "./month";
import { SummaryBand } from "./SummaryBand";
import { UsedChart } from "./UsedChart";
import type { UtilitiesSearch } from "./search";
import { UtilityTable } from "./UtilityTable";
import { WIDE_TIER_QUERY, WIDE_TIER_REM } from "./across";
import { YEAR_SWITCHER_BOX, YearSwitcher } from "./YearSwitcher";
import "./tour";

/** Wide: one column, months across. Split: summary and chart beside a months-down table. */
type Tier = "wide" | "split" | "narrow";

const ROUTE = "/utilities/{-$tab}";

/**
 * Utilities (UX §1–§3, §7): one tab per utility, the year in the header, and per tab the
 * summary band, the chart and the "By month" table, laid out in one of three tiers by the
 * page column's width. The year and the summary's month ride in the URL; the tab is the
 * utility's category id.
 */
export function UtilitiesPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("utilities.title"));
  const navigate = useNavigate();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const search = useSearch({ strict: false }) as UtilitiesSearch;
  const wideColumn = useContentAtLeast(WIDE_TIER_REM, WIDE_TIER_QUERY);
  const splitColumn = useContentAtLeast(59, "(min-width: 1024px)");
  const widthTier: Tier = wideColumn
    ? "wide"
    : splitColumn
      ? "split"
      : "narrow";

  // The years the last answer named; the last is the server's own year. Before any, a year
  // in the address up to this one is asked for as it is, and no year asks for the server's
  // (the browser's clock can be a year ahead on 1 January); after, a year outside them
  // moves to the nearest.
  const [years, setYears] = useState<number[]>();
  const thisYear = new Date().getFullYear();
  const wanted =
    search.year === undefined
      ? years?.at(-1)
      : Math.min(search.year, years?.at(-1) ?? thisYear);
  const year =
    wanted !== undefined && years ? Math.max(wanted, years[0]!) : wanted;
  const query = useUtilities(year);
  const data = query.data;
  useEffect(() => {
    if (data) setYears(data.years);
  }, [data]);
  // Which months Expenses covers: a month it covers with nothing categorised says so.
  const expensesYear = useYear(data?.year ?? year ?? 0, {
    enabled: (data?.year ?? year) !== undefined,
  });
  const covered = useMemo(
    () =>
      new Set(
        (expensesYear.data?.months ?? [])
          .filter((m) => m.source !== "empty")
          .map((m) => m.month),
      ),
    [expensesYear.data],
  );

  // The year before the one shown, for the chart's ticks (the same cache, no new endpoint).
  // Never a year before the first there is; and only an answer for exactly that year counts,
  // so a placeholder from another year never draws the wrong ticks.
  const shownYear = data?.year ?? year ?? 0;
  const lastYear = useUtilities(shownYear - 1, {
    enabled: !!data && shownYear - 1 >= (data.years[0] ?? shownYear),
  });
  const lastYearData =
    lastYear.data?.year === shownYear - 1 ? lastYear.data : undefined;

  const utilities = useMemo(() => data?.utilities ?? [], [data]);
  // A removed utility's address, or a bare /utilities, shows the first one.
  const selected = utilities.find((u) => u.category_id === tab) ?? utilities[0];
  useEffect(() => {
    if (selected && tab !== selected.category_id)
      void navigate({
        to: ROUTE,
        params: { tab: selected.category_id },
        search: (prev: UtilitiesSearch) => prev,
        replace: true,
        resetScroll: false,
      });
  }, [selected, tab, navigate]);
  // A year in the URL outside the years is written back as the one shown.
  useEffect(() => {
    if (years && search.year !== undefined && search.year !== year)
      void navigate({
        to: ROUTE,
        params: (prev: { tab?: string }) => prev,
        search: (prev: UtilitiesSearch) => ({ ...prev, year }),
        replace: true,
        resetScroll: false,
      });
  }, [years, search.year, year, navigate]);

  const goYear = (y: number) =>
    void navigate({
      to: ROUTE,
      params: (prev: { tab?: string }) => prev,
      search: (prev: UtilitiesSearch) => ({
        ...prev,
        year: y,
        month: undefined,
      }),
    });
  const onMonth = (m: string) =>
    void navigate({
      to: ROUTE,
      params: (prev: { tab?: string }) => prev,
      search: (prev: UtilitiesSearch) => ({
        ...prev,
        year: yearOf(m),
        month: m,
      }),
      replace: true,
      // Picking a month only changes what the page compares: it stays where it was scrolled.
      resetScroll: false,
    });
  const [importOpen, setImportOpen] = useState(false);
  // Focus goes back to Import when the dialog closes. After an import the table remounts on
  // the imported utility and year (it is keyed by both): focus waits for that table's button.
  const importRef = useRef<HTMLButtonElement>(null);
  const [refocusImport, setRefocusImport] = useState<{
    year: number;
    tab: string;
  } | null>(null);
  const shownTab = selected?.category_id;
  const settled = !query.isPlaceholderData;
  useEffect(() => {
    if (
      refocusImport &&
      data?.year === refocusImport.year &&
      shownTab === refocusImport.tab &&
      settled
    ) {
      importRef.current?.focus();
      setRefocusImport(null);
    }
  }, [refocusImport, data?.year, shownTab, settled]);

  const page = (header: ReactNode, body: ReactNode) => (
    <section className={PAGE}>
      {header}
      {body}
    </section>
  );
  const plainHeader = (
    <PageHeader title={t("utilities.title")} actions={<ShowMeAround />} />
  );

  if (!data && query.isError)
    return page(
      plainHeader,
      <Alert tone="danger" role="alert">
        {errorMessage(query.error, t)}
      </Alert>,
    );
  if (!data)
    return page(
      <PageHeader
        title={t("utilities.title")}
        // Holds the switcher's place, so the header doesn't move when it arrives.
        actions={<div aria-hidden="true" className={YEAR_SWITCHER_BOX} />}
      />,
      <LoadingPanel tier={widthTier} />,
    );
  if (!selected)
    return page(
      plainHeader,
      <EmptyState
        icon={<Gauge />}
        titleAs="h2"
        title={t("utilities.empty.title")}
        body={t("utilities.empty.body")}
        actionProps={{ "data-tour": "utilities.categories" }}
        action={
          <AppLink to="/admin/categories" className={buttonClass("primary")}>
            {t("utilities.empty.action")}
          </AppLink>
        }
      />,
    );

  const busy = query.isPlaceholderData;
  const month = pickMonth(
    search.month,
    selected,
    data.year,
    data.current_month,
  );
  const importButton = (
    <Button
      ref={importRef}
      variant="secondary"
      size="sm"
      icon={<Upload aria-hidden="true" className="h-4 w-4" />}
      onClick={() => setImportOpen(true)}
      data-tour="utilities.import"
    >
      {t("utilities.table.import")}
    </Button>
  );
  const table = (layout: "across" | "down") => (
    <UtilityTable
      key={`${selected.category_id}-${data.year}`}
      utility={selected}
      year={data.year}
      currency={data.currency}
      currentMonth={data.current_month}
      month={month}
      onMonth={onMonth}
      layout={layout}
      covered={covered}
      actions={importButton}
    />
  );
  const summary = (
    <SummaryBand
      utility={selected}
      month={month}
      onMonth={onMonth}
      currency={data.currency}
      currentMonth={data.current_month}
      firstYear={data.years[0] ?? data.year}
    />
  );
  // Dimmed while the next year loads: the old one stays on screen meanwhile.
  const chart = (
    <div
      className={`flex flex-1 flex-col transition-opacity duration-normal ${busy ? "opacity-60" : ""}`}
    >
      <UsedChart
        utility={selected}
        previousYear={lastYearData?.utilities.find(
          (u) => u.category_id === selected.category_id,
        )}
        year={data.year}
        month={month}
        currentMonth={data.current_month}
        aligned={widthTier === "wide"}
      />
    </div>
  );

  let body: ReactNode;
  if (selected.unit === null)
    // A utility with no unit: only what it costs, in one column whatever the width.
    body = (
      <div className="flex flex-col gap-6">
        <Alert
          tone="info"
          action={
            <AppLink
              to="/admin/categories"
              search={{ category: selected.category_id }}
              className="link"
              data-tour="utilities.unit"
            >
              {t("utilities.noUnit.link")}
            </AppLink>
          }
        >
          {t("utilities.noUnit.body", { name: selected.name })}
        </Alert>
        {table(widthTier === "wide" ? "across" : "down")}
      </div>
    );
  else if (widthTier === "split")
    body = (
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] items-stretch gap-6">
        <div className="flex min-w-0 flex-col gap-6">
          {summary}
          {chart}
        </div>
        {table("down")}
      </div>
    );
  else
    body = (
      <div className="flex flex-col gap-6">
        {summary}
        {chart}
        {table(widthTier === "wide" ? "across" : "down")}
      </div>
    );

  return page(
    <PageHeader
      title={t("utilities.title")}
      actions={
        <>
          <YearSwitcher
            year={year ?? data.year}
            min={data.years[0] ?? data.year}
            max={data.years.at(-1) ?? data.year}
            onChange={goYear}
          />
          <ShowMeAround />
        </>
      }
    />,
    // The strip and its panel are one block, as on Expenses.
    <div className="flex flex-col gap-4">
      <div data-tour="utilities.tabs">
        <Tabs
          label={t("utilities.tabs")}
          tabs={utilities.map((u) => ({
            key: u.category_id,
            label: u.name,
            icon: (
              <span aria-hidden="true" className="emoji">
                {u.emoji}
              </span>
            ),
            truncate: true,
          }))}
          value={selected.category_id}
          onChange={(id) =>
            void navigate({
              to: ROUTE,
              params: { tab: id },
              search: (prev: UtilitiesSearch) => prev,
              replace: true,
            })
          }
        />
      </div>
      <div
        role="tabpanel"
        id={tabPanelId(selected.category_id)}
        aria-labelledby={tabId(selected.category_id)}
        aria-busy={busy || undefined}
      >
        {body}
      </div>
      {importOpen && (
        <ImportDialog
          onClose={() => {
            setImportOpen(false);
            setRefocusImport({ year: data.year, tab: selected.category_id });
          }}
          onDone={(importedYear, categoryIds) => {
            setImportOpen(false);
            // The tab stays when it was imported; else the first utility imported.
            const tab = categoryIds.includes(selected.category_id)
              ? selected.category_id
              : (categoryIds[0] ?? selected.category_id);
            setRefocusImport({ year: importedYear, tab });
            // Last year may be new to the household: it is a year to show from now on,
            // before the next answer lists it (else the page would move back to this one).
            setYears((ys) =>
              ys && !ys.includes(importedYear)
                ? [...ys, importedYear].sort((a, b) => a - b)
                : ys,
            );
            void navigate({
              to: ROUTE,
              params: { tab },
              search: (prev: UtilitiesSearch) => ({
                ...prev,
                year: importedYear,
                month: undefined,
              }),
            });
          }}
        />
      )}
    </div>,
  );
}

/** The summary's month: the URL's when it is in the shown year and not to come, else §4's. */
function pickMonth(
  fromUrl: string | undefined,
  utility: UtilityOut,
  year: number,
  currentMonth: string,
) {
  return fromUrl && yearOf(fromUrl) === year && fromUrl <= currentMonth
    ? fromUrl
    : defaultMonth(utility, year, currentMonth);
}

/** The first load, in the final tier's shape (UX §2.2). */
function LoadingPanel({ tier }: { tier: Tier }) {
  const band = (
    <div className={`${CARD} ${CARD_PADDING} flex flex-col gap-5`}>
      <Skeleton className="h-10 w-52 sm:w-60" />
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-3 w-48" />
          </div>
        ))}
      </div>
    </div>
  );
  const chart = (
    <div className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}>
      <Skeleton className="h-5 w-16" />
      {/* The plot's frame: 24px above, 200px (240px from 1800px), 32px of month names. */}
      <Skeleton className="h-64 w-full 3xl:h-[296px]" />
    </div>
  );
  const table = (rows: number) => (
    <div className={`${CARD} flex flex-col gap-3 p-4 sm:p-5`}>
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-6 w-full" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  );
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <div className="flex h-10 items-center gap-3 border-b border-border">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-5 w-24" />
        ))}
      </div>
      {tier === "split" ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] gap-6">
          <div className="flex min-w-0 flex-col gap-6">
            {band}
            {chart}
          </div>
          {table(6)}
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          {band}
          {chart}
          {table(tier === "wide" ? 3 : 6)}
        </div>
      )}
    </div>
  );
}
