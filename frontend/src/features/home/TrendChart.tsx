import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Category } from "@/features/categories/useCategories";
import { monthLabel } from "@/features/expenses/month";
import type { YearSeries } from "@/features/expenses/overview/chartData";
import { monthName } from "@/features/expenses/overview/labels";
import { axisMoney } from "@/features/expenses/overview/chartData";
import { LEGEND, YearColumns } from "@/features/expenses/overview/YearColumns";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { netTone } from "@/shared/tone";
import { PAGE_ICONS } from "@/app/navigation";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import {
  VIEW_H,
  VIEW_W,
  trendChart,
  type TrendColumn,
  type TrendMonth,
} from "./trend";

const INCOME = "rgb(var(--success))";

type View = "total" | "category";
const VIEWS: { value: View; key: string }[] = [
  { value: "total", key: "home.trend.total" },
  { value: "category", key: "home.trend.byCategory" },
];
const VIEW_KEY = "finpanel.trendView";

/** Total or by category: a per-browser preference, so it survives reloads. */
function useView() {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "category"
        ? "category"
        : "total";
    } catch {
      return "total";
    }
  });
  const choose = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  };
  return [view, choose] as const;
}

/**
 * Twelve months of spending as columns with income as a line over them, on one shared scale,
 * so a month that spent more than came in shows as a column above the line. The running month
 * is drawn lighter and its line segment dashed: both are still moving. Mouse users get a
 * tooltip with the month's figures; everyone gets the same numbers in a table that screen
 * readers read instead of the drawing.
 *
 * "By category" swaps the columns for the same months stacked by top category (the shared
 * colour key, so the categories match everywhere else), income still a line across them; the
 * category table further down the page is that view's figures in full.
 */
export function TrendChart({
  months,
  series,
  categories,
  currency,
  current,
}: {
  months: TrendMonth[];
  series: YearSeries;
  categories: Category[];
  currency: string;
  current: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const [view, setView] = useView();
  // One scale for both views: the category stacks' (it covers refunds clamped out of the
  // stacks and the running month's uncategorised spending too).
  const chart = trendChart(months, current, series.max);
  const money = (v: string, signDisplay?: "exceptZero") =>
    formatMoney(v, currency, locale, { signDisplay });
  const axis = axisMoney(locale, currency);
  const title = (c: TrendColumn) =>
    c.running
      ? t("home.trend.monthSoFar", { month: monthLabel(c.month, vocab) })
      : monthLabel(c.month, vocab);
  const n = chart.columns.length;

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex h-full flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.trend.title")}
        icon={PAGE_ICONS.expenses}
        actions={
          <>
            {!chart.empty && (
              <div
                role="group"
                aria-label={t("home.trend.view")}
                className="flex gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
              >
                {VIEWS.map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    aria-pressed={v.value === view}
                    onClick={() => setView(v.value)}
                    className={`min-h-7 whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-2.5 text-xs text-text transition-colors ${
                      v.value === view
                        ? "bg-surface font-medium shadow-sm ring-1 ring-border"
                        : "hover:bg-surface/60"
                    }`}
                  >
                    {t(v.key)}
                  </button>
                ))}
              </div>
            )}
            {/* The Overview is one month: this one. */}
            <AppLink
              to="/expenses/overview"
              search={{ month: current }}
              className="link text-sm"
            >
              {t("home.trend.overview")}
            </AppLink>
          </>
        }
      />
      {chart.empty ? (
        // Nothing booked anywhere yet: a chart of zeros says less than a sentence.
        <p className="grid flex-1 place-items-center py-10 text-center text-sm text-text-muted">
          {t("home.trend.empty")}
        </p>
      ) : (
        <>
          {view === "category" ? (
            <YearColumns
              series={series}
              categories={categories}
              currency={currency}
              title={t("home.trend.categoryChart")}
            />
          ) : (
            <>
              <div aria-hidden="true" className={`${LEGEND} gap-4`}>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-chart-1" />
                  {t("home.trend.spent")}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="relative h-0.5 w-4 rounded-full bg-success">
                    <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-success ring-2 ring-surface" />
                  </span>
                  {t("home.trend.income")}
                </span>
              </div>
              {/* The same frame as By category: 24px above the plot, the plot, then 40px for
                  the month names and the running month's "so far". */}
              <div aria-hidden="true" className="flex gap-3 pt-6">
                {/* The y axis: three labels on the gridlines they name. */}
                <div className="relative h-56 w-14 shrink-0 3xl:h-72 text-right text-xs tabular-nums text-text-muted">
                  <span className="absolute right-0 top-0 -translate-y-1/2">
                    <Sensitive>{axis(chart.top)}</Sensitive>
                  </span>
                  <span className="absolute right-0 top-1/2 -translate-y-1/2">
                    <Sensitive>{axis(chart.half)}</Sensitive>
                  </span>
                  <span className="absolute bottom-0 right-0 translate-y-1/2">
                    {axis("0")}
                  </span>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="relative h-56 3xl:h-72">
                    <div className="absolute inset-x-0 top-0 border-t border-dashed border-border" />
                    <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
                    <div className="absolute inset-x-0 bottom-0 border-t border-border-strong" />
                    {/* Equal slots with the spacing inside them (padding, not a flex gap), so
                    each column's centre is exactly where the line puts its vertex. */}
                    <div className="absolute inset-0 flex items-end">
                      {chart.columns.map((c, i) => (
                        <div
                          key={c.month}
                          className="group relative flex h-full flex-1 items-end justify-center px-0.5 sm:px-1"
                        >
                          {c.bar !== null && (
                            <div
                              className={`w-full max-w-9 rounded-t-sm transition-colors ${
                                c.running
                                  ? "bg-chart-1/35 ring-1 ring-inset ring-chart-1/60"
                                  : "bg-chart-1 group-hover:bg-primary-hover"
                              }`}
                              style={{ height: `${c.bar * 100}%` }}
                            />
                          )}
                          <div
                            className={`pointer-events-none absolute bottom-full z-20 mb-1 hidden whitespace-nowrap rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md group-hover:block ${
                              // Kept inside the plot at both ends.
                              i < 2
                                ? "left-0"
                                : i > n - 3
                                  ? "right-0"
                                  : "left-1/2 -translate-x-1/2"
                            }`}
                          >
                            <div className="font-medium text-text">
                              {title(c)}
                            </div>
                            {c.source === "empty" ? (
                              <div className="text-text-muted">
                                {t("home.trend.noData")}
                              </div>
                            ) : (
                              <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
                                <dt className="text-text-muted">
                                  {t("home.trend.spent")}
                                </dt>
                                <dd className="text-right text-text">
                                  <Sensitive>{money(c.spent)}</Sensitive>
                                </dd>
                                <dt className="text-text-muted">
                                  {t("home.trend.income")}
                                </dt>
                                <dd className="text-right text-text">
                                  <Sensitive>{money(c.income)}</Sensitive>
                                </dd>
                                <dt className="text-text-muted">
                                  {t("home.trend.net")}
                                </dt>
                                <dd
                                  className={`text-right font-medium ${netTone(c.net) || "text-text"}`}
                                >
                                  <Sensitive>
                                    {money(c.net, "exceptZero")}
                                  </Sensitive>
                                </dd>
                              </dl>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {/* The income line, stretched over the plot; the stroke keeps its width. */}
                    <svg
                      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                    >
                      {chart.segments.map((s) => (
                        <line
                          key={s.to}
                          x1={s.x1}
                          y1={s.y1}
                          x2={s.x2}
                          y2={s.y2}
                          stroke={INCOME}
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeDasharray={s.dashed ? "4 3" : undefined}
                          vectorEffect="non-scaling-stroke"
                        />
                      ))}
                    </svg>
                    {/* Markers in HTML, so they stay round however the SVG is stretched. The
                    running month's is hollow: its income is not all in yet. */}
                    {chart.columns.map(
                      (c) =>
                        c.line !== null && (
                          <span
                            key={c.month}
                            className={`pointer-events-none absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                              c.running
                                ? "bg-surface ring-[1.5px] ring-success"
                                : "bg-success ring-2 ring-surface"
                            }`}
                            style={{
                              left: `${c.x * 100}%`,
                              top: `${(1 - c.line) * 100}%`,
                            }}
                          />
                        ),
                    )}
                  </div>
                  <div className="flex text-center text-xs text-text-muted">
                    {chart.columns.map((c) => (
                      <span
                        key={c.month}
                        className="flex h-8 flex-1 flex-col px-0.5"
                      >
                        <span
                          className={`truncate ${c.running ? "font-medium text-text" : ""}`}
                        >
                          {monthName(c.month, vocab, "short")}
                        </span>
                        {c.running && (
                          <span className="truncate">
                            {t("expenses.overview.soFar")}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
          {/* A table ignores sr-only's 1px width: wrapped, it can't widen a phone's page. */}
          <div className="sr-only">
            <table>
              <caption>{t("home.trend.title")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("home.trend.month")}</th>
                  <th scope="col">{t("home.trend.spent")}</th>
                  <th scope="col">{t("home.trend.income")}</th>
                  <th scope="col">{t("home.trend.net")}</th>
                </tr>
              </thead>
              <tbody>
                {chart.columns.map((c) => (
                  <tr key={c.month}>
                    <th scope="row">{title(c)}</th>
                    {c.source === "empty" ? (
                      <td colSpan={3}>{t("home.trend.noData")}</td>
                    ) : (
                      <>
                        <td>
                          <Sensitive>{money(c.spent)}</Sensitive>
                        </td>
                        <td>
                          <Sensitive>{money(c.income)}</Sensitive>
                        </td>
                        <td>
                          <Sensitive>{money(c.net, "exceptZero")}</Sensitive>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
