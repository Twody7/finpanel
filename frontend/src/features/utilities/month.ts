import type { UtilityOut } from "./api";

/**
 * The summary's month when the URL names none (UX §4): the latest month of the year with a
 * reading, else the latest with a Paid, else the current month (this year) or December.
 */
export function defaultMonth(
  utility: UtilityOut,
  year: number,
  currentMonth: string,
): string {
  const latest = (has: (m: UtilityOut["months"][number]) => boolean) =>
    utility.months.filter(has).at(-1)?.month;
  return (
    latest((m) => m.consumption !== null) ??
    latest((m) => m.paid !== null) ??
    (Number(currentMonth.slice(0, 4)) === year ? currentMonth : `${year}-12`)
  );
}

/**
 * Whether a month's Paid is still coming in: the running month, while Expenses' live entries
 * (or nothing yet) make it, never an import or the sheet. Its Paid and Per unit read "so far".
 */
export const paidSoFar = (
  m: UtilityOut["months"][number],
  currentMonth: string,
) =>
  m.month === currentMonth &&
  m.paid_source !== "sheet" &&
  m.paid_source !== "expenses_imported";
