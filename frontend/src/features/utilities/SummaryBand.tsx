import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MonthSwitcher } from "@/features/expenses/MonthSwitcher";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { UtilityOut } from "./api";
import { Comparisons } from "./Comparisons";
import { paidSoFar } from "./month";
import { formatQuantity } from "./quantity";

// Written out whole (Tailwind only generates classes it finds as literal text): the two
// cells sit side by side from a 40rem band, and the comparisons go beside the value from a
// 30rem cell.

/**
 * The summary band (UX §4): the month switcher, then the month's Used and Per unit, each
 * with its comparisons. The month is the page's (the switcher here, or a month header in the
 * table, moves it); stepping past January or December changes the year with it, which the
 * page's `onMonth` does. Per unit is money, so Hide amounts blurs it and its percentages;
 * Used is not, and stays.
 */
export function SummaryBand({
  utility,
  month,
  onMonth,
  currency,
  currentMonth,
  firstYear,
}: {
  utility: UtilityOut;
  /** The summary's month, "YYYY-MM". */
  month: string;
  onMonth: (month: string) => void;
  currency: string;
  /** The running month: the switcher's last. */
  currentMonth: string;
  /** The first year with anything: its January is the switcher's first month. */
  firstYear: number;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const m = utility.months.find((x) => x.month === month);
  const unit = utility.unit ?? "";
  const consumption = m?.consumption ?? null;
  const perUnit = m?.per_unit ?? null;
  // A save that changes this month's figures flashes them once; a month step does not.
  const identity = `${utility.category_id}|${month}`;
  const usedFlash = useChangeCount(identity, consumption);
  const perUnitFlash = useChangeCount(identity, perUnit);

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-5 [container-type:inline-size]`}
    >
      <h2 id={headingId} className="sr-only">
        {t("utilities.summary.title")}
      </h2>
      <MonthSwitcher
        month={month}
        max={currentMonth}
        min={`${firstYear}-01`}
        onChange={onMonth}
      />
      <div
        className={`grid grid-cols-1 gap-5 [@container(min-width:40rem)]:grid-cols-2`}
      >
        <Cell
          term={t("utilities.summary.used")}
          value={
            consumption === null ? null : formatQuantity(consumption, locale)
          }
          unit={unit}
          flash={usedFlash}
          detail={
            consumption === null ? (
              <Hint>{t("utilities.summary.typeIt")}</Hint>
            ) : (
              <Comparisons
                changes={m?.consumption_changes ?? null}
                month={month}
              />
            )
          }
        />
        <Cell
          term={t(
            m && paidSoFar(m, currentMonth)
              ? "utilities.summary.soFar"
              : "utilities.summary.perUnit",
          )}
          value={
            perUnit === null ? null : (
              <Sensitive>
                {formatMoney(perUnit, currency, locale, {
                  minimumFractionDigits: 4,
                  maximumFractionDigits: 4,
                })}
              </Sensitive>
            )
          }
          unit={t("utilities.summary.per", { unit })}
          flash={perUnitFlash}
          detail={
            perUnit === null ? (
              <Hint>{t("utilities.summary.needsBoth")}</Hint>
            ) : (
              <Comparisons
                changes={m?.per_unit_changes ?? null}
                month={month}
                sensitive
              />
            )
          }
          className={`border-t border-border pt-5 [@container(min-width:40rem)]:border-l [@container(min-width:40rem)]:border-t-0 [@container(min-width:40rem)]:pl-6 [@container(min-width:40rem)]:pt-0`}
        />
      </div>
    </section>
  );
}

/**
 * One figure: its term, the value with its unit muted beside it, and the comparisons (or a
 * one-line hint when there is no value). The cell is a container, so the comparisons move
 * beside the value by the cell's own width, whether the band is wide or sits in a column.
 */
function Cell({
  term,
  value,
  unit,
  flash,
  detail,
  className = "",
}: {
  term: string;
  /** Null shows a muted "—", without its unit. */
  value: ReactNode;
  unit: string;
  /** How many times the value changed in place: each change flashes it once. */
  flash: number;
  detail: ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 [container-type:inline-size] ${className}`}>
      <dl
        className={`grid grid-cols-1 gap-x-6 gap-y-1 [@container(min-width:30rem)]:grid-cols-[auto_1fr]`}
      >
        <dt
          className={`text-sm font-medium text-text-muted [@container(min-width:30rem)]:col-span-2`}
        >
          {term}
        </dt>
        <dd className="whitespace-nowrap text-2xl font-semibold tabular-nums text-text">
          {value === null ? (
            <span className="text-text-muted">—</span>
          ) : (
            <span
              // Remounted on each change, so the highlight runs once per new value.
              key={flash}
              className={`rounded-sm ${flash > 0 ? "motion-safe:animate-value-flash" : ""}`}
            >
              {value}
              <span className="text-base font-normal text-text-muted">
                {" "}
                {unit}
              </span>
            </span>
          )}
        </dd>
        <dd
          className={`min-w-0 [@container(min-width:30rem)]:self-end [@container(min-width:30rem)]:pb-1`}
        >
          {detail}
        </dd>
      </dl>
    </div>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-sm text-text-muted">{children}</p>;
}

/**
 * How many times `value` changed while `identity` (the utility and month shown) stayed the
 * same. Adjusted while rendering, so the highlight starts with the value.
 */
function useChangeCount(identity: string, value: string | null) {
  const [seen, setSeen] = useState({ identity, value });
  const [count, setCount] = useState(0);
  if (seen.identity !== identity || seen.value !== value) {
    setSeen({ identity, value });
    if (seen.identity === identity) setCount(count + 1);
  }
  return count;
}
