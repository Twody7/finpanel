import { CardRow } from "@/shared/ui/Card";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DEFAULT_PAGES } from "@/app/navigation";
import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "@/features/expenses/api";
import { yearOf } from "@/features/expenses/month";
import { useLastTwelve } from "@/features/expenses/overview/useLastTwelve";
import { YearTable } from "@/features/expenses/overview/YearTable";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useSyncTrackingContext } from "@/features/accounts/syncTrackingContext";
import { useFollowSyncs } from "./useFollowSyncs";
import { useOverview } from "@/features/investments/api";
import { useNetWorth } from "@/features/networth/api";
import { useEverydayCash, usePlanCurrent } from "@/features/plan/api";
import { useSetting } from "@/features/settings/useSettings";
import { displayLocale } from "@/shared/format";
import { IconButton } from "@/shared/ui/IconButton";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { BalancesCard } from "./BalancesCard";
import { CriticalBanner } from "./CriticalBanner";
import { KpiBand } from "./KpiBand";
import { ToSort } from "./ToSort";
import { TopCategories } from "./TopCategories";
import { TrendChart } from "./TrendChart";
import { lastTwelve } from "./trend";

/**
 * The household at a glance, most important first: anything that makes the figures wrong,
 * the headline figures, the last twelve months next to where this month's money went, each
 * category's calendar year in full, then what is left to categorise beside the accounts. Built only from what
 * finpanel already serves; blocks with nothing to show stay out of the way. Warnings and
 * setup reminders live in the notifications panel, not here.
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
  // The plan figure follows its page: hidden with it, and absent until the plan is set up.
  const planPage = enabledPages.includes("plan");
  const planCurrent = usePlanCurrent(planPage);
  const showPlan =
    planPage &&
    !planCurrent.isError &&
    (planCurrent.isPending || planCurrent.data?.configured === true);
  const categories = useCategories(true).data ?? [];
  const twelve = useLastTwelve(categories);
  const month = twelve.month;
  const summary = useSummary(month);

  // Gated on the settled query: `data` is undefined before the fetch, and that must not
  // read as "no accounts" for a render.
  const accountList = accounts.data ?? [];
  const hasAccounts = !accounts.isPending && accountList.length > 0;
  // The everyday money is a cell of the band, so the band waits for this read to settle
  // (success or failure) and appears once, in its final shape. A failure just drops the cell.
  // It runs beside /accounts (it answers `accounts: 0` when there is nothing), not after it.
  const everyday = useEverydayCash();
  // The investments are a cell of the band too, on the same terms: read while their page is
  // on, waited for, and a failure only drops the cell. Shares the page's cached overview.
  const investmentsPage = enabledPages.includes("investments");
  const investments = useOverview(undefined, {
    enabled: investmentsPage,
    retry: false,
  });
  // Net worth leads the band on the same terms: read while its page is on, waited for, and a
  // failure only drops the cell. Shares the Net worth page's cached figures.
  const networthPage = enabledPages.includes("networth");
  const netWorth = useNetWorth({ enabled: networthPage, retry: false });

  const trend = lastTwelve(twelve.months, month);
  const previous = trend[10];
  const previousFigures =
    previous && previous.source !== "empty" ? previous : undefined;
  const chart = expenses && !twelve.isPending;
  const topSlot = expenses && hasAccounts;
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
      <PageHeader title={t("nav.home")} description={monthText} />
      <SyncBoost />
      <CriticalBanner />
      {/* BalancesCard owns the first-run state (no accounts yet): its copy names what is
          missing and where to fix it, so no figures render around an empty household. */}
      {hasAccounts &&
        !everyday.isPending &&
        !(investmentsPage && investments.isPending) &&
        !(networthPage && netWorth.isPending) && (
          <KpiBand
            accounts={accountList}
            month={month}
            summary={expenses ? summary.data : undefined}
            previous={previousFigures}
            everyday={everyday.data}
            investments={investmentsPage ? investments.data : undefined}
            netWorth={networthPage ? netWorth.data : undefined}
            planLink={planPage}
            plan={showPlan}
          />
        )}
      {/* Cards in a row stretch to the taller one, and each card's footer sits at its
          bottom. Phone: one column in the same order. */}
      {/* The year's trend beside where this month's money went; each category's year in
          full beneath; then what is left to categorise beside the accounts. Cards in a row
          stretch to the taller one. Phone: one column in this order. */}
      <CardRow cols={3}>
        {chart && (
          <div className={topSlot ? "xl:col-span-2" : "xl:col-span-3"}>
            <TrendChart
              months={trend}
              series={twelve.series}
              categories={categories}
              currency={currency}
              current={month}
            />
          </div>
        )}
        {topSlot &&
          // Held back until the colour key is known, so its bars don't change colour; a
          // placeholder keeps its place so the chart beside it never changes width.
          (summary.data && !twelve.isPending ? (
            <TopCategories
              month={month}
              summary={summary.data}
              categories={categories}
              colour={twelve.series.colour}
            />
          ) : (
            <div
              aria-hidden="true"
              className="min-h-64 animate-pulse rounded-lg bg-surface-subtle"
            />
          ))}
        {chart && (
          <YearTable
            months={yearData?.months ?? []}
            currency={currency}
            categories={categories}
            series={twelve.series}
            title={t("home.categoryTable.title")}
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
            className="xl:col-span-3"
          />
        )}
        {expenses && hasAccounts && (
          <div className="xl:col-span-2">
            <ToSort month={month} categories={categories} />
          </div>
        )}
        <div className={expenses && hasAccounts ? "" : "xl:col-span-3"}>
          <BalancesCard />
        </div>
      </CardRow>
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
