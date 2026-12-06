import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Landmark } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { DEFAULT_PAGES, PAGE_ICONS } from "@/app/navigation";
import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "@/features/expenses/api";
import { yearOf } from "@/features/expenses/month";
import { useLastTwelve } from "@/features/expenses/overview/useLastTwelve";
import { YearTable } from "@/features/expenses/overview/YearTable";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useSyncTrackingContext } from "@/features/accounts/syncTrackingContext";
import { useOverview } from "@/features/investments/api";
import { useNetWorth } from "@/features/networth/api";
import { useEverydayCash } from "@/features/plan/api";
import { useSetting } from "@/features/settings/useSettings";
import { useTrackers } from "@/features/trackers/api";
import { displayLocale } from "@/shared/format";
import { buttonClass } from "@/shared/ui/Button";
import { CardRow } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { IconButton } from "@/shared/ui/IconButton";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { ACCOUNTS_ROUTE } from "./balances";
import { CriticalBanner } from "./CriticalBanner";
import { MoneyNow } from "./MoneyNow";
import { MonthBand } from "./MonthBand";
import { TrackersCard } from "./TrackersCard";
import { TrendChart } from "./TrendChart";
import { lastTwelve } from "./trend";
import "./tour";
import { useFollowSyncs } from "./useFollowSyncs";

/**
 * The household at a glance, most used first: anything that makes the figures wrong, the
 * everyday money with Sync, beside Liquid, Net worth, Cash available and the investments;
 * then this month's figures; the last twelve months beside the trackers' totals; then each
 * category's calendar year in full. Built only from what finpanel already serves;
 * blocks with nothing to show stay out of the way. Warnings and setup reminders live in the
 * notifications panel, not here.
 */
export function HomePage() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const household = useHousehold();
  // Refetched each minute and when the window regains focus, so a scheduled sync's result
  // shows without a reload; the figures built from the same balances follow it.
  const accounts = useAccounts();
  useFollowSyncs(accounts.data);
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    DEFAULT_PAGES,
  );
  // Spending blocks link into Expenses; a household that hid that page doesn't get them.
  const expenses = enabledPages.includes("expenses");
  const planPage = enabledPages.includes("plan");
  const categories = useCategories(true).data ?? [];
  const twelve = useLastTwelve(categories);
  const month = twelve.month;
  const summary = useSummary(month);

  // Gated on the settled query: `data` is undefined before the fetch, and that must not
  // read as "no accounts" for a render.
  const accountList = accounts.data ?? [];
  const hasAccounts = !accounts.isPending && accountList.length > 0;
  // The money cards wait for every read they are built from to settle (success or failure),
  // so they appear once, in their final shape; a failure just drops its figure. Each runs
  // beside /accounts, not after it.
  const everyday = useEverydayCash();
  const investmentsPage = enabledPages.includes("investments");
  const investments = useOverview(undefined, {
    enabled: investmentsPage,
    retry: false,
  });
  const networthPage = enabledPages.includes("networth");
  const netWorth = useNetWorth({ enabled: networthPage, retry: false });
  const moneyReady =
    !everyday.isPending &&
    !(investmentsPage && investments.isPending) &&
    !(networthPage && netWorth.isPending);
  // The active trackers, in the menu's order, while their page is on.
  const trackersPage = enabledPages.includes("trackers");
  const trackers = (useTrackers(false, { enabled: trackersPage }).data ?? [])
    .filter((tr) => !tr.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order);
  const showTrackers = trackersPage && trackers.length > 0;

  const trend = lastTwelve(twelve.months, month);
  const previous = trend[10];
  const previousFigures =
    previous && previous.source !== "empty" ? previous : undefined;
  const chart = expenses && !twelve.isPending;
  const showMonth = expenses && hasAccounts;
  // The by-category table is a calendar year, this one unless the person steps back.
  const thisYear = yearOf(month);
  const [year, setYear] = useState(thisYear);
  const yearData = useYear(year).data;
  const currency = twelve.currency ?? household.data?.base_currency ?? "EUR";

  // The current month as context for every figure below. A month name is vocabulary, so
  // it takes the UI language with the household's region for ordering.
  const monthText = new Intl.DateTimeFormat(
    displayLocale(i18n.language, locale),
    { month: "long", year: "numeric" },
  ).format(new Date());

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className={PAGE}>
      <PageHeader
        title={t("nav.home")}
        description={monthText}
        actions={<ShowMeAround />}
      />
      <SyncBoost />
      <CriticalBanner />
      {accounts.isPending ? null : !hasAccounts ? (
        // A first run: no figures around an empty household, only what is missing and
        // where to fix it.
        <EmptyState
          icon={<Landmark />}
          title={t("home.balances.empty.title")}
          body={t("home.balances.empty.body")}
          action={
            // A move to the Accounts tab: a real link, in the primary button's look.
            <AppLink
              to={ACCOUNTS_ROUTE}
              data-tour="dashboard.start"
              className={buttonClass("primary")}
            >
              {t("home.balances.empty.action")}
            </AppLink>
          }
        />
      ) : moneyReady ? (
        <MoneyNow
          accounts={accountList}
          everyday={everyday.data}
          investments={investmentsPage ? investments.data : undefined}
          netWorth={networthPage ? netWorth.data : undefined}
          planLink={planPage}
        />
      ) : (
        // The money cards' place, held while their reads settle, so nothing below jumps.
        <div
          aria-hidden="true"
          data-testid="money-placeholder"
          className="min-h-56 animate-pulse rounded-lg bg-surface-subtle"
        />
      )}
      {showMonth &&
        (summary.data ? (
          <MonthBand
            month={month}
            summary={summary.data}
            previous={previousFigures}
          />
        ) : (
          <div
            aria-hidden="true"
            className="min-h-28 animate-pulse rounded-lg bg-surface-subtle"
          />
        ))}
      {/* The twelve months' trend beside the trackers' totals: cards in a row stretch to
          the taller one. Phone: one column in this order. */}
      {(expenses || showTrackers) && (
        <CardRow cols={3}>
          {/* The chart's place is held while its months load, so the trackers beside it
              never take the whole row first. */}
          {expenses && (
            <div
              data-tour={chart && hasAccounts ? "dashboard.months" : undefined}
              className={showTrackers ? "xl:col-span-2" : "xl:col-span-3"}
            >
              {chart ? (
                <TrendChart
                  months={trend}
                  series={twelve.series}
                  categories={categories}
                  currency={currency}
                  current={month}
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="h-full min-h-96 animate-pulse rounded-lg bg-surface-subtle"
                />
              )}
            </div>
          )}
          {showTrackers && (
            <div className={expenses ? "" : "xl:col-span-3"}>
              <TrackersCard trackers={trackers} />
            </div>
          )}
        </CardRow>
      )}
      {chart && (
        <div data-tour={hasAccounts ? "dashboard.categories" : undefined}>
          <YearTable
            months={yearData?.months ?? []}
            currency={currency}
            categories={categories}
            series={twelve.series}
            title={t("home.categoryTable.title")}
            icon={PAGE_ICONS.expenses}
            emptyText={t("home.categoryTable.empty", { year })}
            actions={
              <div className="flex items-center gap-1">
                <IconButton
                  size="sm"
                  label={t("home.categoryTable.previous")}
                  icon={<ChevronLeft aria-hidden="true" className="h-4 w-4" />}
                  onClick={() => setYear(year - 1)}
                />
                <span className="min-w-12 text-center text-sm font-medium tabular-nums text-text">
                  {year}
                </span>
                <IconButton
                  size="sm"
                  label={t("home.categoryTable.next")}
                  icon={<ChevronRight aria-hidden="true" className="h-4 w-4" />}
                  disabled={year >= thisYear}
                  onClick={() => setYear(year + 1)}
                />
              </div>
            }
          />
        </div>
      )}
    </section>
  );
}

/**
 * While a sync started here or on Accounts runs, the balances are polled quickly, as Accounts
 * does. Its own component, so the tracker's changes re-render this and not the whole page.
 */
function SyncBoost() {
  const { boostUntil } = useSyncTrackingContext();
  useAccounts(boostUntil);
  return null;
}
