import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import type { Txn } from "../api";
import { monthLabel, monthName } from "../month";

/** The month an entry was booked in: the one it counts in unless someone moved it. */
export const bookedMonth = (row: Txn) => row.effective_date.slice(0, 7);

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
  const booked = bookedMonth(row);
  const month = row.counts_in_month;
  if (month === booked) return null;
  const crossYear = month.slice(0, 4) !== booked.slice(0, 4);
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
    row.counts_in_source === "rule"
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
