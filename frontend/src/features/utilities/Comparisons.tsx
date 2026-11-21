import { useTranslation } from "react-i18next";
import { addMonths, monthLabel, yearOf } from "@/features/expenses/month";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatPct } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { UtilityChangeOut, UtilityChangesOut } from "./api";

/** The list's layout: one line beside the value in a wide cell, one per line under it. */
const LIST =
  "flex flex-col gap-1 [@container(min-width:30rem)]:flex-row [@container(min-width:30rem)]:flex-wrap [@container(min-width:30rem)]:gap-x-4";

type Slot = {
  key: string;
  change: UtilityChangeOut | undefined;
  /** "vs Feb". */
  label: string;
  /** What screen readers hear it compared with: "February", "the average of 5 months". */
  base: string;
};

/**
 * A month's three comparisons (UX §4): vs last month, vs the same month last year, vs the
 * average of the twelve months before. Neutral on purpose: an arrow and a percentage in body
 * ink, never green or red, since a rise in use is not good or bad by itself. A comparison
 * with no base keeps its place as "—", so stepping months never reflows the band. Screen
 * readers hear one sentence each rather than the arrows. `sensitive` (Per unit's, which is
 * money) blurs the percentages under Hide amounts; the labels stay readable.
 */
export function Comparisons({
  changes,
  month,
  sensitive = false,
}: {
  changes: UtilityChangesOut | null;
  /** The compared month, "YYYY-MM". */
  month: string;
  sensitive?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [hidden] = useHideAmounts();
  const prev = addMonths(month, -1);
  const lastYear = addMonths(month, -12);
  const count = changes?.average_months ?? 0;
  const slots: Slot[] = [
    {
      key: "prev",
      change: changes?.last_month,
      label: t("utilities.compare.prev", {
        month: monthName(prev, vocab, "short"),
      }),
      // January's last month is in the year before: said with its year.
      base:
        yearOf(prev) === yearOf(month)
          ? monthName(prev, vocab)
          : monthLabel(prev, vocab),
    },
    {
      key: "lastYear",
      change: changes?.last_year,
      label: t("utilities.compare.lastYear", {
        month: monthLabel(lastYear, vocab, "short"),
      }),
      base: monthLabel(lastYear, vocab),
    },
    {
      key: "avg",
      change: changes?.average,
      // Twelve months is "the average"; fewer say how many it rests on.
      label:
        count > 0 && count < 12
          ? t("utilities.compare.avgOf", { count })
          : t("utilities.compare.avg"),
      base: t("utilities.compare.srAvg", { count }),
    },
  ];

  return (
    <ul className={LIST}>
      {slots.map(({ key, change, label, base }) => {
        const pct = change?.pct ?? null;
        const figure =
          pct === null
            ? null
            : {
                arrow: pct > 0 ? "▲" : pct < 0 ? "▼" : "=",
                pct: formatPct(String(Math.abs(pct)), locale, { decimals: 0 }),
              };
        const spoken =
          figure === null
            ? t("utilities.compare.srNone", { base })
            : sensitive && hidden
              ? t("utilities.compare.srHidden", { base })
              : t(
                  pct! > 0
                    ? "utilities.compare.srUp"
                    : pct! < 0
                      ? "utilities.compare.srDown"
                      : "utilities.compare.srSame",
                  { pct: figure.pct, base },
                );
        const shown = figure && `${figure.arrow} ${figure.pct}`;
        return (
          <li key={key} className="whitespace-nowrap text-sm">
            <span aria-hidden="true">
              {figure === null ? (
                <span className="text-text-muted">—</span>
              ) : (
                <span className="font-medium tabular-nums text-text">
                  {sensitive ? <Sensitive>{shown}</Sensitive> : shown}
                </span>
              )}
              <span className="text-text-muted"> {label}</span>
            </span>
            <span className="sr-only">{spoken}</span>
          </li>
        );
      })}
    </ul>
  );
}
