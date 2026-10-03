import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { niceMax } from "@/features/expenses/overview/chartData";
import { monthLabel } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { fromUnits, ratio, toUnits } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";

export type TrendMonth = {
  month: string;
  spent: string;
  source: "live" | "imported" | "empty";
};

/**
 * Twelve months of spending as one series of columns, the current month lighter because it
 * is still running. One colour (the kit's first chart colour): there is one series, so a
 * legend or a second hue would be decoration. Mouse users get a tooltip; everyone gets the
 * same numbers in a table that screen readers read instead of the drawing.
 */
export function SpendingTrend({
  months,
  currency,
  current,
}: {
  months: TrendMonth[];
  currency: string;
  current: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const peak = months.reduce(
    (m, x) => (toUnits(x.spent) > toUnits(m) ? x.spent : m),
    "0",
  );
  const top = niceMax(peak);
  const half = fromUnits(toUnits(top) / 2n);
  const money = (v: string) => formatMoney(v, currency, locale);
  const axis = (v: string) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 0,
    }).format(v as never);
  // Nothing booked anywhere, or nothing sorted into spending yet: a chart of zeros says less
  // than a sentence.
  const empty = toUnits(peak) <= 0n;

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.trend.title")}
        actions={
          <AppLink
            to="/expenses/overview"
            search={{ month: current }}
            className="link text-sm"
          >
            {t("home.trend.overview")}
          </AppLink>
        }
      />
      {empty ? (
        <p className="py-10 text-center text-sm text-text-muted">
          {t("home.trend.empty")}
        </p>
      ) : (
        <>
          <div aria-hidden="true" className="flex gap-3">
            {/* The y axis: three labels on the gridlines they name. */}
            <div className="relative h-48 w-14 shrink-0 text-right text-xs tabular-nums text-text-muted">
              <span className="absolute right-0 top-0 -translate-y-1/2">
                {axis(top)}
              </span>
              <span className="absolute right-0 top-1/2 -translate-y-1/2">
                {axis(half)}
              </span>
              <span className="absolute bottom-0 right-0 translate-y-1/2">
                {axis("0")}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="relative h-48">
                <div className="absolute inset-x-0 top-0 border-t border-dashed border-border" />
                <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
                <div className="absolute inset-x-0 bottom-0 border-t border-border-strong" />
                <div className="absolute inset-0 flex items-end gap-1 sm:gap-2">
                  {months.map((m) => {
                    const running = m.month === current;
                    const h = Math.max(ratio(m.spent, top) * 100, 0);
                    return (
                      <div
                        key={m.month}
                        className="group relative flex h-full flex-1 items-end justify-center"
                      >
                        {m.source !== "empty" && (
                          <div
                            className={`w-full max-w-9 rounded-t-sm transition-colors ${
                              running
                                ? "bg-chart-1/35 ring-1 ring-inset ring-chart-1/60"
                                : "bg-chart-1 group-hover:bg-primary-hover"
                            }`}
                            style={{ height: `${h}%` }}
                          />
                        )}
                        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md group-hover:block">
                          <div className="font-medium text-text">
                            {monthLabel(m.month, vocab)}
                          </div>
                          <div className="tabular-nums text-text-muted">
                            {m.source === "empty"
                              ? t("home.trend.noData")
                              : running
                                ? t("home.trend.soFar", {
                                    amount: money(m.spent),
                                  })
                                : money(m.spent)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="flex gap-1 text-center text-xs text-text-muted sm:gap-2">
                {months.map((m) => (
                  <span
                    key={m.month}
                    className={`flex-1 truncate ${m.month === current ? "font-medium text-text" : ""}`}
                  >
                    {new Intl.DateTimeFormat(vocab, {
                      month: "short",
                      timeZone: "UTC",
                    }).format(
                      new Date(
                        Date.UTC(
                          Number(m.month.slice(0, 4)),
                          Number(m.month.slice(5, 7)) - 1,
                          1,
                        ),
                      ),
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <table className="sr-only">
            <caption>{t("home.trend.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("home.trend.month")}</th>
                <th scope="col">{t("home.trend.spent")}</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthLabel(m.month, vocab)}</th>
                  <td>
                    {m.source === "empty"
                      ? t("home.trend.noData")
                      : m.month === current
                        ? t("home.trend.soFar", { amount: money(m.spent) })
                        : money(m.spent)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
