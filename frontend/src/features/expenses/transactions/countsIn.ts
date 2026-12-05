import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import type { Txn } from "../api";
import { monthLabel, monthName } from "../month";

/** The month an entry was booked in: the one it counts in unless someone moved it. */
export const bookedMonth = (row: Txn) => row.effective_date.slice(0, 7);

/** A rule's month shift, as `Rule["month_shift"]` carries it. */
export type MonthShift = {
  months_earlier?: number;
  next_month_from_day?: number | null;
};

/**
 * The month ("YYYY-MM") a rule's shift puts an entry booked on `booked` ("YYYY-MM-DD") in,
 * or null for its own month. Mirrors the server's `rules.rule_month`; both are tested
 * against the same cases.
 */
export function ruleMonth(
  shift: MonthShift | null | undefined,
  booked: string,
): string | null {
  const year = Number(booked.slice(0, 4));
  const month = Number(booked.slice(5, 7));
  const day = Number(booked.slice(8, 10));
  let index = year * 12 + month - 1;
  const earlier = shift?.months_earlier ?? 0;
  const fromDay = shift?.next_month_from_day ?? null;
  if (earlier) index -= earlier;
  else if (fromDay !== null && day >= fromDay) index += 1;
  else return null;
  const y = Math.floor(index / 12);
  return `${String(y).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * The row's month once its rule's shift is `shift` (null: no rule's month any more), as the
 * server derives it, for the list showing `listMonth`. A person's month always stays.
 */
export function withRuleMonth(
  row: Txn,
  shift: MonthShift | null | undefined,
  listMonth?: string,
): Txn {
  if (row.counts_in_source === "manual") return row;
  const shifted = ruleMonth(shift, row.effective_date);
  const month = shifted ?? bookedMonth(row);
  const source = shifted ? ("rule" as const) : null;
  if (month === row.counts_in_month && source === row.counts_in_source)
    return row;
  return {
    ...row,
    counts_in_month: month,
    counts_in_source: source,
    counted_elsewhere: listMonth !== undefined && month !== listMonth,
  };
}

/**
 * The month an entry counts in when it isn't the one it was booked in, null for the rest:
 * whether it lies in another year, and who moved it there (`counts_in_source`).
 */
export function countsInMonth(row: Txn) {
  const month = row.counts_in_month;
  if (month === bookedMonth(row)) return null;
  return {
    month,
    crossYear: month.slice(0, 4) !== row.effective_date.slice(0, 4),
    byRule: row.counts_in_source === "rule",
  };
}

/**
 * The note under a date: "Counts in Aug", for an entry that counts in a month other than
 * the one it was booked in, whichever side of the move the list is on. Null for the rest.
 * `date` is the booked date as the row shows it, for the tooltip.
 */
export function countsInNote(
  row: Txn,
  date: string,
  words: string,
  t: TFunction,
) {
  const moved = countsInMonth(row);
  if (!moved) return null;
  const { month, crossYear, byRule } = moved;
  const short = new Intl.DateTimeFormat(words, {
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
  const note = crossYear
    ? t("expenses.table.countsInYear", {
        month: short,
        year: month.slice(2, 4),
      })
    : t("expenses.table.countsIn", { month: short });
  const title = t(
    byRule
      ? "expenses.table.countsInTitleRule"
      : "expenses.table.countsInTitle",
    {
      date,
      month: crossYear ? monthLabel(month, words) : monthName(month, words),
    },
  );
  return { note, title };
}

export function useCountsIn(row: Txn, date: string) {
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
  return countsInNote(row, date, words, t);
}
