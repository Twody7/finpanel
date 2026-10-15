import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Select } from "@/shared/ui/Select";
import { useRules, useYear, type Txn } from "../api";
import { addMonths, currentMonth, monthLabel, yearOf } from "../month";
import { bookedMonth } from "./countsIn";

/** Newest first: 12 months either side of the booked one, never after the current month. */
export function monthChoices(booked: string, today = new Date()): string[] {
  const now = currentMonth(today);
  const out: string[] = [];
  for (let by = 12; by >= -12; by--) {
    const m = addMonths(booked, by);
    if (m <= now) out.push(m);
  }
  return out;
}

type Props = {
  open: boolean;
  row: Txn;
  onClose: () => void;
  /** Saves the month (null: back to the booked one). A rejection shows in the dialog. */
  onSave: (month: string | null) => void | Promise<void>;
};

export function MonthDialog({ open, row, onClose, onSave }: Props) {
  const { t, i18n } = useTranslation();
  const householdLocale = useLocale();
  const words = displayLocale(i18n.language, householdLocale);
  const selectRef = useRef<HTMLSelectElement>(null);
  const booked = bookedMonth(row);
  const [month, setMonth] = useState(row.counts_in_month);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  // The list the page already holds: which months are imported totals.
  const year = useYear(yearOf(month));
  const imported =
    year.data?.months.find((m) => m.month === month)?.source === "imported";
  // A rule that shifts the month decides what "reset" returns to, and picking the booked
  // month must then pin it, since sending nothing would hand it back to the rule.
  const rule = useRules().data?.find((r) => r.id === row.rule?.id);
  const ruleShifts =
    !!rule &&
    (rule.month_shift.months_earlier > 0 ||
      rule.month_shift.next_month_from_day != null);

  const date = new Intl.DateTimeFormat(words, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${row.effective_date}T00:00:00Z`));
  const amount = formatMoney(row.amount, row.currency, householdLocale, {
    signDisplay: "exceptZero",
  });

  async function save(value: string | null) {
    setPending(true);
    setError(undefined);
    try {
      await onSave(value);
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setPending(false);
    }
  }
  const canSave = month !== row.counts_in_month && !pending;
  const saveChosen = () => save(month === booked && !ruleShifts ? null : month);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      initialFocus={selectRef}
      title={t("expenses.month.title")}
    >
      <div className="flex flex-col gap-4">
        <p className="truncate text-sm text-text-muted">
          {t("expenses.month.context", {
            description: row.description,
            amount,
            date,
          })}
        </p>
        <div className="w-full max-w-xs">
          <Select
            ref={selectRef}
            label={t("expenses.month.countsIn")}
            hint={t("expenses.month.hint")}
            value={month}
            onChange={(e) => {
              setError(undefined);
              setMonth(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && canSave) {
                e.preventDefault();
                void saveChosen();
              }
            }}
            options={monthChoices(booked).map((m) => ({
              value: m,
              label:
                m === booked
                  ? t("expenses.month.booked", { month: monthLabel(m, words) })
                  : monthLabel(m, words),
            }))}
          />
        </div>
        {imported && (
          <Alert tone="info" role="status" className="max-w-prose">
            {t("expenses.month.imported", { month: monthLabel(month, words) })}
          </Alert>
        )}
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {row.counts_in_source === "manual" && (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => void save(null)}
            >
              {t(
                ruleShifts
                  ? "expenses.month.resetRule"
                  : "expenses.month.resetAction",
              )}
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={pending}
              disabled={!canSave && !pending}
              onClick={() => void saveChosen()}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
