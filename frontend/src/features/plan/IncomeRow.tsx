import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Hourglass } from "lucide-react";
import { compare } from "@/shared/decimal";
import type { IncomeLine } from "./api";
import {
  AmountEditor,
  LineFeedback,
  LineHint,
  ResetSlot,
  useLineSave,
} from "./LineParts";
import { lineName } from "./lineName";
import { useMoney, withAmount } from "./money";

const ARRIVED = (
  <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-success" />
);
const NOT_ARRIVED = (
  <Hourglass aria-hidden="true" className="h-5 w-5 text-text-muted" />
);

/** The pieces of a row that differ between its states (UX feedback spec §3.2). */
type Shown = {
  lead: ReactNode;
  hint: ReactNode;
  amount: ReactNode;
};

/**
 * One expected income, in the Waiting card and in Available's "Income this month". Live it
 * can be edited until it arrives; frozen it says how the confirmed plan counted it, with the
 * arrival shown live. The second line always says arrived or not: the icon is not the only
 * signal.
 */
export function IncomeRow({
  income,
  month,
  currency,
  frozen,
}: {
  income: IncomeLine;
  month: string;
  currency: string;
  /** The plan is confirmed (or can't be planned): nothing is edited, figures are as confirmed. */
  frozen: boolean;
}) {
  const { t } = useTranslation();
  const { money, locale } = useMoney(currency);
  const name = lineName(income, locale, t);
  const { save, saving, error } = useLineSave(month, income.rule_id);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const hint = (text: ReactNode) => (
    <span className="text-xs text-text-muted">{text}</span>
  );
  const figure = (value: string, muted: boolean) => (
    <span
      className={`text-sm tabular-nums ${muted ? "text-text-muted" : "text-text"}`}
    >
      {money(value)}
    </span>
  );

  let shown: Shown;
  if (!frozen && income.arrived) {
    shown = {
      lead: ARRIVED,
      hint: hint(t("plan.incomes.arrived")),
      amount: figure(income.arrived_amount ?? income.amount, true),
    };
  } else if (!frozen) {
    shown = {
      lead: NOT_ARRIVED,
      hint: (
        <LineHint
          line={income}
          currency={currency}
          prefix={t("plan.incomes.notArrived")}
        />
      ),
      amount: (
        <span className="flex items-center gap-1">
          <AmountEditor
            label={t("plan.amountLabel", { label: name })}
            value={income.amount}
            disabled={saving}
            invalid={invalid}
            errorId={errorId}
            onInvalid={setInvalid}
            onCommit={(amount) => save({ amount, included: true })}
          />
          <ResetSlot
            saving={saving}
            overridden={income.overridden}
            label={name}
            onReset={() => void save({ amount: null, included: true })}
          />
        </span>
      ),
    };
  } else if (income.counted_as_estimate && income.arrived) {
    const arrived = income.arrived_amount ?? income.amount;
    shown = {
      lead: ARRIVED,
      hint: hint(
        compare(arrived, income.amount) === 0 ? (
          t("plan.incomes.arrivedLater")
        ) : (
          <>
            {t("plan.incomes.arrivedLater")}
            {" · "}
            {withAmount(t, "plan.incomes.countedAs", money(income.amount))}
          </>
        ),
      ),
      amount: figure(arrived, false),
    };
  } else if (income.counted_as_estimate) {
    shown = {
      lead: NOT_ARRIVED,
      hint: hint(t("plan.incomes.stillEstimate")),
      amount: figure(income.amount, false),
    };
  } else if (income.arrived) {
    shown = {
      lead: ARRIVED,
      hint: hint(t("plan.incomes.arrived")),
      amount: figure(income.arrived_amount ?? income.amount, true),
    };
  } else {
    // Frozen, never counted and still not here: only a plan confirmed before incomes were
    // counted after Start anyway. Say it plainly rather than claim it arrived.
    shown = {
      lead: NOT_ARRIVED,
      hint: hint(t("plan.incomes.notArrived")),
      amount: figure(income.amount, true),
    };
  }

  return (
    <li className="grid min-h-12 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2">
      {shown.lead}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-text">{name}</span>
        {shown.hint}
      </div>
      {shown.amount}
      <div className="col-span-3 flex flex-col gap-2 empty:hidden">
        <LineFeedback invalid={invalid} errorId={errorId} error={error} />
      </div>
    </li>
  );
}

/** Not arrived first, then arrived (as Bills: to come, then paid). */
export function byArrival(incomes: IncomeLine[]): IncomeLine[] {
  return [
    ...incomes.filter((i) => !i.arrived),
    ...incomes.filter((i) => i.arrived),
  ];
}
