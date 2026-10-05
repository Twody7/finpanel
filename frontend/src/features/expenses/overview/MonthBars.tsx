import { useId } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Summary } from "../api";
import { ratio, sign, sum } from "@/shared/decimal";
import { monthBars, type Colour } from "./chartData";
import { monthName } from "./labels";

type Props = {
  month: string;
  summary: Summary;
  categories: Category[];
  colour?: (id: string) => Colour;
};

const HATCH =
  "repeating-linear-gradient(45deg, rgb(var(--chart-other)) 0 2px, transparent 2px 6px)";

/**
 * The month's spending per category as horizontal bars, biggest first, each with its amount
 * printed beside it: the bars give the proportions, the figures the answer, so nothing rests
 * on colour. Refunds and income are not spending, so they follow as plain text rows. Each
 * figure is a category's total for the month, so "Hide amounts" blurs it; the bars stay.
 */
export function MonthBars({ month, summary, categories, colour }: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const { bars, refunds, income, uncategorised } = monthBars(
    summary,
    categories,
    colour,
  );
  const money = (a: string, opts?: { signDisplay?: "always" }) =>
    formatMoney(a, summary.currency, locale, opts);
  // Each bar's share of the month's spending, the pie's answer printed beside the bar.
  const spent = sum([
    ...bars.map((b) => b.amount),
    uncategorised?.amount ?? "0",
  ]);
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const share = (amount: string) =>
    sign(spent) > 0 ? percent.format(ratio(amount, spent)) : undefined;

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("expenses.overview.month", { month: monthName(month, vocab) })}
      />
      {bars.length === 0 && !uncategorised ? (
        <p className="py-6 text-center text-sm text-text-muted">
          {t("expenses.overview.monthEmpty")}
        </p>
      ) : (
        <dl className="flex flex-col gap-1">
          {bars.map((b) => (
            <Row
              key={b.categoryId}
              label={
                <>
                  <span aria-hidden="true" className="emoji mr-1">
                    {b.emoji}
                  </span>
                  <span>{b.label}</span>
                </>
              }
              amount={money(b.amount)}
              share={share(b.amount)}
              ratio={b.ratio}
              fill={{
                backgroundColor: b.colour?.css ?? "rgb(var(--chart-other))",
              }}
            />
          ))}
          {uncategorised && (
            <Row
              label={
                <span>
                  {t("expenses.overview.toSort", {
                    count: uncategorised.count,
                  })}
                </span>
              }
              amount={money(uncategorised.amount)}
              share={share(uncategorised.amount)}
              ratio={uncategorised.ratio}
              fill={{ backgroundImage: HATCH }}
            />
          )}
        </dl>
      )}
      {refunds.length > 0 && (
        <ul className="flex flex-col gap-1 border-t border-border pt-3 text-sm text-text-muted">
          {refunds.map((b) => (
            <li key={b.categoryId} className="flex justify-between gap-3">
              <span className="truncate">
                <span aria-hidden="true" className="emoji mr-1">
                  {b.emoji}
                </span>
                {b.label}
              </span>
              <span className="whitespace-nowrap tabular-nums">
                <Trans
                  i18nKey="expenses.overview.refunds"
                  values={{
                    amount: money(b.amount, { signDisplay: "always" }),
                  }}
                  components={{ amount: <Sensitive /> }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      {income.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <h3 className="text-sm font-medium text-text-muted">
            {t("expenses.overview.income")}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {income.map((b) => (
              <li key={b.categoryId} className="flex justify-between gap-3">
                <span className="truncate">
                  <span aria-hidden="true" className="emoji mr-1">
                    {b.emoji}
                  </span>
                  {b.label}
                </span>
                <span className="whitespace-nowrap font-medium tabular-nums">
                  <Sensitive>{money(b.amount)}</Sensitive>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Row({
  label,
  amount,
  share,
  ratio,
  fill,
}: {
  label: React.ReactNode;
  amount: string;
  share?: string;
  ratio: number;
  fill: React.CSSProperties;
}) {
  return (
    <div className="grid min-h-8 grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3 text-sm">
      <dt className="truncate text-text">{label}</dt>
      <dd className="flex items-center gap-3">
        <div className="flex-1" aria-hidden="true">
          {/* 12px thick, square at the baseline (left), round at the data end. */}
          <div
            className="h-3 rounded-r-sm"
            style={{ width: `${ratio * 100}%`, ...fill }}
          />
        </div>
        {share && (
          <span className="min-w-9 text-right text-xs tabular-nums text-text-muted">
            {share}
          </span>
        )}
        <span className="min-w-20 whitespace-nowrap text-right font-medium tabular-nums">
          <Sensitive>{amount}</Sensitive>
        </span>
      </dd>
    </div>
  );
}
