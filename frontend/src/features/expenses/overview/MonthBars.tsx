import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import type { Summary } from "../api";
import { monthBars, type Colour } from "./chartData";
import { CARD, monthName } from "./labels";

type Props = {
  month: string;
  summary: Summary;
  categories: Category[];
  colour?: (id: string) => Colour;
};

const HATCH =
  "repeating-linear-gradient(45deg, rgb(var(--chart-other)) 0 2px, transparent 2px 6px)";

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

  return (
    <section aria-labelledby={headingId} className={CARD}>
      <h2 id={headingId} className="mb-3 text-base font-semibold">
        {t("expenses.overview.month", { month: monthName(month, vocab) })}
      </h2>
      <dl className="flex flex-col gap-2">
        {bars.map((b) => (
          <Row
            key={b.categoryId}
            label={
              <>
                <span aria-hidden="true">{b.emoji} </span>
                <span>{b.label}</span>
              </>
            }
            amount={money(b.amount)}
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
                {t("expenses.overview.uncategorised", {
                  count: uncategorised.count,
                })}
              </span>
            }
            amount={money(uncategorised.amount)}
            ratio={uncategorised.ratio}
            fill={{ backgroundImage: HATCH }}
          />
        )}
      </dl>
      {refunds.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 text-sm text-text-muted">
          {refunds.map((b) => (
            <li key={b.categoryId} className="flex justify-between gap-3">
              <span className="truncate">
                <span aria-hidden="true">{b.emoji} </span>
                {b.label}
              </span>
              <span className="tabular-nums">
                {t("expenses.overview.refunds", {
                  amount: money(b.amount, { signDisplay: "always" }),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {income.length > 0 && (
        <>
          <h3 className="mb-1 mt-4 text-xs font-medium uppercase tracking-wide text-text-muted">
            {t("expenses.overview.income")}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {income.map((b) => (
              <li key={b.categoryId} className="flex justify-between gap-3">
                <span className="truncate">
                  <span aria-hidden="true">{b.emoji} </span>
                  {b.label}
                </span>
                <span className="tabular-nums">{money(b.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Row({
  label,
  amount,
  ratio,
  fill,
}: {
  label: React.ReactNode;
  amount: string;
  ratio: number;
  fill: React.CSSProperties;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-center gap-3 text-sm">
      <dt className="truncate">{label}</dt>
      <dd className="flex items-center gap-3">
        <div className="flex-1" aria-hidden="true">
          {/* <=24px thick, square at the baseline (left), 4px round data-end. */}
          <div
            className="h-3 rounded-r"
            style={{ width: `${ratio * 100}%`, ...fill }}
          />
        </div>
        <span className="min-w-20 text-right tabular-nums">{amount}</span>
      </dd>
    </div>
  );
}
