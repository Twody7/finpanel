import { useId } from "react";
import { CircleMinus, CirclePlus, Scale } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Summary } from "@/features/expenses/api";
import { addMonths, monthName } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import { netTone } from "@/shared/tone";

const CELL = "bg-surface p-4 sm:p-5";
/** Money out, money in, and the balance of the two. */
const ICONS = { spent: CircleMinus, income: CirclePlus, net: Scale };

/**
 * This month's spending, income and net, each with last month's figure beneath, as one card
 * divided into cells. While entries are still to categorise, a footer line links to them.
 */
export function MonthBand({
  month,
  summary,
  previous,
}: {
  month: string;
  summary: Summary;
  /** Last month's figures, when there is a month to compare with. */
  previous?: { spent: string; income: string; net: string };
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const name = monthName(month, vocab);
  const previousName = monthName(addMonths(month, -1), vocab, "short");
  const money = (v: string, signDisplay?: "exceptZero") =>
    formatMoney(v, summary.currency, locale, { signDisplay });
  const hasMonth = summary.booked > 0 || summary.source === "imported";
  const hasUnsorted = summary.source === "live" && summary.unsorted > 0;

  // Last month's figure as a reference, not a difference: early in a month a "less than
  // September" is true of every partial month and says nothing. Muted, net included: its
  // colour belongs to this month's figure.
  const comparison = (key: "spent" | "income" | "net") => {
    const value = previous?.[key];
    if (!hasMonth || value === undefined) return undefined;
    if (key !== "net" && sign(value) === 0) return undefined;
    return (
      <Trans
        i18nKey="home.kpi.previous"
        values={{
          month: previousName,
          amount: money(value, key === "net" ? "exceptZero" : undefined),
        }}
        components={{ amount: <Sensitive>{null}</Sensitive> }}
      />
    );
  };

  return (
    <section aria-labelledby={headingId} className={`${CARD} overflow-hidden`}>
      <h2 id={headingId} className="sr-only">
        {t("home.kpi.title")}
      </h2>
      {/* gap-px over a border-coloured ground draws the dividers. Phone: Spent full width,
          Income and Net sharing a row; from sm, three in a row. */}
      <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3">
        {(["spent", "income", "net"] as const).map((key) => (
          <div
            key={key}
            className={`${CELL} ${key === "spent" ? "col-span-2 sm:col-span-1" : ""}`}
          >
            <Stat
              icon={ICONS[key]}
              // The month is the page header's: said to a screen reader, not shown again.
              label={
                <>
                  {t(`home.kpi.${key}`)}
                  <span className="sr-only">
                    {" "}
                    {t("home.kpi.inMonth", { month: name })}
                  </span>
                </>
              }
              value={
                hasMonth ? (
                  // Net takes its tone (green in, red out); spent and income stay neutral.
                  <span
                    className={key === "net" ? netTone(summary.net) : undefined}
                  >
                    <Sensitive>
                      {money(
                        summary[key],
                        key === "net" ? "exceptZero" : undefined,
                      )}
                    </Sensitive>
                  </span>
                ) : (
                  "—"
                )
              }
              note={hasMonth ? comparison(key) : t("home.kpi.nothingYet")}
            />
          </div>
        ))}
      </dl>
      {(hasUnsorted || summary.other_currency > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2.5 text-sm text-text-muted sm:px-5">
          {hasUnsorted && (
            <>
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-warning"
              />
              <AppLink to="/expenses" search={{ month }} className="link">
                {t("home.kpi.toSort", { count: summary.unsorted })}
              </AppLink>
            </>
          )}
          {summary.other_currency > 0 && (
            <span>
              {t("expenses.summary.otherCurrency", {
                count: summary.other_currency,
              })}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
