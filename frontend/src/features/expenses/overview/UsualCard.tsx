import { useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney } from "@/shared/format";
import { sign } from "@/shared/decimal";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { useHideAmounts } from "@/shared/privacy";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Tooltip } from "@/shared/ui/Tooltip";
import { useYear, type Summary } from "../api";
import { yearOf } from "../month";
import { USUAL_MIN_MONTHS, usualComparison, type Colour } from "./chartData";

const SHOWN = 8;

type Props = {
  month: string;
  summary: Summary;
  categories: Category[];
  colour?: (id: string) => Colour;
};

/**
 * What is unusual about the month: each spending category's bar against a tick at its usual
 * (the average of the up to twelve months before), with the difference printed. The tick and
 * the figure carry the meaning, never the colour alone.
 */
export function UsualCard({ month, summary, categories, colour }: Props) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const thisYear = useYear(yearOf(month));
  const lastYear = useYear(yearOf(month) - 1);
  const usual = usualComparison(
    month,
    [...(lastYear.data?.months ?? []), ...(thisYear.data?.months ?? [])],
    summary,
    categories,
  );
  const money = (a: string, signed = false) =>
    formatMoney(a, summary.currency, locale, {
      ...(signed ? { signDisplay: "exceptZero" as const } : {}),
    });
  const enough = usual.months >= USUAL_MIN_MONTHS;
  const [hidden] = useHideAmounts();
  // The biggest changes first; the small ones wait behind "Show all".
  const [all, setAll] = useState(false);
  const shown = all ? usual.rows : usual.rows.slice(0, SHOWN);

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("expenses.overview.usual")}
        description={
          enough && usual.rows.length > 0 ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-4 rounded-sm bg-chart-other"
                />
                {t("expenses.overview.usualBar")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-3.5 w-0.5 bg-text"
                />
                {t("expenses.overview.usualTick", { count: usual.months })}
              </span>
            </span>
          ) : undefined
        }
      />
      {!thisYear.data || !lastYear.data ? null : !enough ? (
        <p className="flex-1 place-content-center py-6 text-center text-sm text-text-muted">
          {t("expenses.overview.usualTooSoon", { count: USUAL_MIN_MONTHS })}
        </p>
      ) : usual.rows.length === 0 ? (
        <p className="flex-1 place-content-center py-6 text-center text-sm text-text-muted">
          {t("expenses.overview.monthEmpty")}
        </p>
      ) : (
        <dl className="flex flex-col gap-1">
          {shown.map((r) => {
            const change = sign(r.difference);
            return (
              <div
                key={r.categoryId}
                className="grid min-h-8 grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3 text-sm"
              >
                <dt className="truncate text-text">
                  <span aria-hidden="true" className="emoji mr-1">
                    {r.emoji}
                  </span>
                  {r.label}
                </dt>
                <dd className="flex items-center gap-3">
                  {/* The bar is this month, the tick the usual, on one scale. */}
                  {/* Both figures on hover, unless amounts are hidden; assistive tech
                      hears them in the text beside the bar. */}
                  <Tooltip
                    side="top"
                    hoverOnly
                    follow
                    label={
                      hidden
                        ? t("expenses.overview.usualTipHidden")
                        : t("expenses.overview.usualTip", {
                            amount: money(r.amount),
                            average: money(r.average),
                          })
                    }
                  >
                    <div className="relative h-5 flex-1" aria-hidden="true">
                      <div
                        className="absolute left-0 top-1 h-3 rounded-r-sm"
                        style={{
                          width: `${r.ratio * 100}%`,
                          backgroundColor:
                            colour?.(r.categoryId).css ??
                            "rgb(var(--chart-other))",
                        }}
                      />
                      <div
                        className="absolute top-0 h-5 w-0.5 bg-text"
                        style={{ left: `calc(${r.averageRatio * 100}% - 1px)` }}
                      />
                    </div>
                  </Tooltip>
                  <span className="min-w-36 whitespace-nowrap text-right tabular-nums">
                    <span className="sr-only">
                      {t("expenses.overview.usualSr", {
                        amount: money(r.amount),
                        average: money(r.average),
                      })}
                    </span>
                    {change === 0 ? (
                      <span className="text-text-muted">
                        <Trans
                          i18nKey="expenses.overview.asUsual"
                          values={{ average: money(r.average) }}
                          components={{ amount: <Sensitive /> }}
                        />
                      </span>
                    ) : (
                      <>
                        <Sensitive>
                          <span className="font-medium">
                            {money(r.difference, true)}
                          </span>
                        </Sensitive>{" "}
                        {/* The usual itself, printed: the tick has a value. */}
                        <span className="text-text-muted">
                          <Trans
                            i18nKey="expenses.overview.vsUsual"
                            values={{ average: money(r.average) }}
                            components={{ amount: <Sensitive /> }}
                          />
                        </span>
                      </>
                    )}
                  </span>
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {enough && usual.rows.length > SHOWN && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all
              ? t("expenses.overview.usualFewer")
              : t("expenses.overview.usualAll", { count: usual.rows.length })}
          </Button>
        </div>
      )}
    </section>
  );
}
