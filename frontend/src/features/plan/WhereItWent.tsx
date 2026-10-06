import { useId } from "react";
import { useTranslation } from "react-i18next";
import { monthName } from "@/features/expenses/month";
import { abs, fromUnits, ratio, toUnits } from "@/shared/decimal";
import type { Plan, Transfer } from "./api";
import { useMoney, withAmount } from "./money";

type Key = "expenses" | "savings" | "investing" | "other" | "leftOver";

// Written out whole: Tailwind only generates classes it finds as literal text.
const SWATCH: Record<Key, string> = {
  expenses: "bg-chart-1",
  savings: "bg-chart-3",
  investing: "bg-chart-5",
  other: "bg-chart-4",
  leftOver: "bg-chart-other",
};

type Segment = { key: Key; units: bigint };

/** What a checklist line actually moved: the matched entry's amount, else the plan's. */
const moved = (x: Transfer): bigint =>
  toUnits(x.matched ? abs(x.matched.amount) : x.amount);

/**
 * The month's part-to-whole, in exact minor units (feedback spec §1.3). Without a confirmed
 * plan there are no transfers: money moved to savings counts as left over.
 */
export function whereItWent(
  spent: string,
  income: string,
  transfers: Transfer[],
): { segments: Segment[]; leftOver: bigint; notMoved: number } {
  const done = transfers.filter(
    (x) => x.state === "matched" || x.state === "manual",
  );
  const total = (role: Transfer["role"]) =>
    done.filter((x) => x.role === role).reduce((acc, x) => acc + moved(x), 0n);
  const planned = (role: Transfer["role"]) =>
    transfers.some((x) => x.role === role);
  const spentUnits = toUnits(spent);
  const savings = total("savings");
  const investing = total("investing");
  const other = total(null);
  const leftOver = toUnits(income) - spentUnits - savings - investing - other;
  const segments: Segment[] = [];
  if (spentUnits > 0n) segments.push({ key: "expenses", units: spentUnits });
  if (savings > 0n || planned("savings"))
    segments.push({ key: "savings", units: savings });
  if (investing > 0n || planned("investing"))
    segments.push({ key: "investing", units: investing });
  if (other > 0n) segments.push({ key: "other", units: other });
  if (leftOver > 0n) segments.push({ key: "leftOver", units: leftOver });
  return {
    segments,
    leftOver,
    notMoved: transfers.length - done.length,
  };
}

/**
 * "Where the money went", inside a closed month's card: one 100% stacked bar and a legend of
 * mini-stats that prints every value, so the bar needs no tooltip. The plot keeps its height
 * whatever the data; amounts follow Hide amounts, percents stay.
 */
export function WhereItWent({
  plan,
  month,
  confirmed,
}: {
  plan: Plan;
  month: string;
  /** A plan was confirmed: its checklist lines are the transfers that happened. */
  confirmed: boolean;
}) {
  const { t } = useTranslation();
  const { money, locale } = useMoney(plan.currency);
  const titleId = useId();
  const { spent, income } = plan.close;
  if (spent == null) return null;
  const name = monthName(month, locale);
  const title = (
    <h3 id={titleId} className="text-sm font-semibold text-text">
      {t("plan.where.title")}
    </h3>
  );
  const incomeValue = income ?? "0";
  if (toUnits(spent) <= 0n && toUnits(incomeValue) <= 0n) {
    return (
      <div className="flex flex-col gap-1">
        {title}
        <p className="text-sm text-text-muted">
          {t("plan.where.empty", { month: name })}
        </p>
      </div>
    );
  }

  const transfers = confirmed ? plan.transfers.filter((x) => x.id != null) : [];
  const { segments, leftOver, notMoved } = whereItWent(
    spent,
    incomeValue,
    transfers,
  );
  const total = fromUnits(segments.reduce((acc, s) => acc + s.units, 0n));
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        {title}
        <p className="text-sm text-text-muted">
          {leftOver < 0n
            ? withAmount(t, "plan.where.over", money(fromUnits(-leftOver)))
            : withAmount(t, "plan.where.ofIncome", money(incomeValue))}
        </p>
      </div>
      <div
        aria-hidden="true"
        className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full"
      >
        {segments.map((s) => {
          const share = ratio(fromUnits(s.units), total);
          return (
            <div
              key={s.key}
              className={`h-full ${SWATCH[s.key]} ${s.units > 0n ? "min-w-1" : ""}`}
              style={{ flexBasis: `${share * 100}%` }}
            />
          );
        })}
      </div>
      <ul aria-labelledby={titleId} className="flex flex-wrap gap-x-8 gap-y-4">
        {segments.map((s) => (
          <li key={s.key} className="flex min-w-[8.5rem] flex-col gap-0.5">
            <span
              data-part="label"
              className="flex items-center gap-2 text-sm text-text-muted"
            >
              <span
                aria-hidden="true"
                className={`size-2.5 shrink-0 rounded-sm ${SWATCH[s.key]}`}
              />
              {t(`plan.where.${s.key}`)}
            </span>
            <span className="flex items-baseline gap-2">
              <span
                data-part="amount"
                className="whitespace-nowrap text-lg font-semibold tabular-nums text-text"
              >
                {money(fromUnits(s.units))}
              </span>
              <span
                data-part="percent"
                className="whitespace-nowrap text-xs tabular-nums text-text-muted"
              >
                {percent.format(ratio(fromUnits(s.units), total))}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {!confirmed && (
        <p className="text-xs text-text-muted">
          {t("plan.where.noPlan", { month: name })}
        </p>
      )}
      {notMoved > 0 && (
        <p className="text-xs text-text-muted">
          {t("plan.where.notCounted", { count: notMoved })}
        </p>
      )}
    </div>
  );
}
