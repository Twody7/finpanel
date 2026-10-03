import { useTranslation } from "react-i18next";
import { PAGES } from "@/app/navigation";
import { useCategories } from "@/features/categories/useCategories";
import { useSummary, useYear } from "@/features/expenses/api";
import { addMonths, currentMonth, yearOf } from "@/features/expenses/month";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useSetting } from "@/features/settings/useSettings";
import { displayLocale } from "@/shared/format";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { BalancesCard } from "./BalancesCard";
import { KpiBand } from "./KpiBand";
import { NeedsAttention } from "./NeedsAttention";
import { RecentTransactions } from "./RecentTransactions";
import { SpendingTrend, type TrendMonth } from "./SpendingTrend";
import { TopCategories } from "./TopCategories";

/**
 * Wizard steps that can be finished later, and where in Admin that happens. "accounts" has
 * no `setup_progress` entry of its own (connecting a bank is not a wizard step) so it is
 * judged by whether any account exists yet, not by `progress`.
 */
const RESUMABLE = [
  { step: "household", to: "/admin", labelKey: "setup.steps.household" },
  {
    step: "integrations",
    to: "/admin/integrations",
    labelKey: "setup.steps.integrations",
  },
  {
    step: "categories",
    to: "/admin/categories",
    labelKey: "setup.steps.categories",
  },
  {
    step: "accounts",
    to: "/admin/accounts",
    labelKey: "setup.steps.accounts",
  },
] as const;

/**
 * The household at a glance, most important first: anything that needs attention, the
 * headline figures, the year's spending next to the accounts behind the cash figure, then
 * this month's latest entries and biggest categories. Built only from what finpanel already
 * serves; blocks with nothing to show stay out of the way.
 */
export function HomePage() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const household = useHousehold();
  const accounts = useAccounts();
  const progress = household.data?.setup_progress ?? {};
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

  // Both queries feed the same list; waiting for both to settle avoids showing a partial
  // set of buttons (e.g. only "Accounts") for one render before the rest catch up. Bringing
  // `hasAccounts` under the same gate (rather than leaving it `false` from `data` being
  // `undefined` pre-fetch) matters beyond `unfinished`: nothing here otherwise stops that
  // pre-fetch "no accounts" reading from driving a real render.
  const ready = !household.isPending && !accounts.isPending;
  const accountList = accounts.data ?? [];
  const hasAccounts = ready && accountList.length > 0;
  // Setup used to end on "nothing to show yet" with no mention of the steps just skipped.
  const unfinished = ready
    ? RESUMABLE.filter((r) =>
        r.step === "accounts"
          ? !hasAccounts
          : progress[r.step as keyof typeof progress] === "skipped",
      )
    : [];

  const yearMonths = [
    ...(lastYear.data?.months ?? []),
    ...(thisYear.data?.months ?? []),
  ];
  const trend: TrendMonth[] = Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(month, i - 11);
    const found = yearMonths.find((x) => x.month === m);
    return found
      ? { month: m, spent: found.spent, source: found.source }
      : { month: m, spent: "0", source: "empty" };
  });
  const previous = trend[10];
  const previousSpent =
    previous && previous.source !== "empty" ? previous.spent : undefined;
  const trendReady = !thisYear.isPending && !lastYear.isPending;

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
      <NeedsAttention unfinished={unfinished} />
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
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        {expenses && trendReady && (
          <div className="xl:col-span-2">
            <SpendingTrend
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
        <div className={expenses && trendReady ? "" : "xl:col-span-3"}>
          <BalancesCard />
        </div>
      </div>
      {expenses && hasAccounts && (
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <RecentTransactions month={month} categories={categories} />
          </div>
          {summary.data && (
            <TopCategories
              month={month}
              summary={summary.data}
              categories={categories}
            />
          )}
        </div>
      )}
    </section>
  );
}
