import { useTranslation } from "react-i18next";
import { PAGES } from "@/app/navigation";
import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "@/features/expenses/api";
import { currentMonth, yearOf } from "@/features/expenses/month";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useSetting } from "@/features/settings/useSettings";
import { displayLocale } from "@/shared/format";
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
 * the headline figures, the year's spending and income next to the accounts behind the cash
 * figure, then what is left to sort and where this month's money went. Built only from what
 * finpanel already serves; blocks with nothing to show stay out of the way. Warnings and
 * setup reminders live in the notifications panel, not here.
 */
export function HomePage() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const household = useHousehold();
  const accounts = useAccounts();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    PAGES.map((p) => p.key),
  );
  // Spending blocks link into Expenses; a household that hid that page doesn't get them.
  const expenses = enabledPages.includes("expenses");
  const month = currentMonth();
  const summary = useSummary(month);
  const thisYear = useYear(yearOf(month));
  // Twelve months back crosses into last year for every month but December.
  const lastYear = useYear(yearOf(month) - 1);
  const categories = useCategories(true).data ?? [];

  // Gated on the settled query: `data` is undefined before the fetch, and that must not
  // read as "no accounts" for a render.
  const accountList = accounts.data ?? [];
  const hasAccounts = !accounts.isPending && accountList.length > 0;

  const trend = lastTwelve(
    [...(lastYear.data?.months ?? []), ...(thisYear.data?.months ?? [])],
    month,
  );
  const previous = trend[10];
  const previousSpent =
    previous && previous.source !== "empty" ? previous.spent : undefined;
  const trendReady = !thisYear.isPending && !lastYear.isPending;
  const chart = expenses && trendReady;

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
      <CriticalBanner />
      {/* BalancesCard owns the first-run state (no accounts yet): its copy names what is
          missing and where to fix it, so no figures render around an empty household. */}
      {hasAccounts && (
        <KpiBand
          accounts={accountList}
          month={month}
          summary={expenses ? summary.data : undefined}
          previousSpent={previousSpent}
        />
      )}
      {/* No items-start: cards in a row stretch to the taller one, and each card's footer
          sits at its bottom. Phone: one column in the same order. */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {chart && (
          <div className="xl:col-span-2">
            <TrendChart
              months={trend}
              currency={
                thisYear.data?.currency ??
                household.data?.base_currency ??
                "EUR"
              }
              current={month}
            />
          </div>
        )}
        <div className={chart ? "" : "xl:col-span-3"}>
          <BalancesCard />
        </div>
        {expenses && hasAccounts && (
          <>
            <div className="xl:col-span-2">
              <ToSort month={month} categories={categories} />
            </div>
            {summary.data && (
              <TopCategories
                month={month}
                summary={summary.data}
                categories={categories}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}
