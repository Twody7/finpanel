import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { addMonths, monthLabel } from "./month";

type Props = { month: string; max: string; onChange: (month: string) => void };

const arrow =
  "rounded p-1.5 text-text-muted hover:bg-surface-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-40 disabled:hover:bg-transparent";

/** ◀ September 2026 ▶. Later months are reachable only up to `max` (see ExpensesPage). */
export function MonthSwitcher({ month, max, onChange }: Props) {
  const { t, i18n } = useTranslation();
  const locale = displayLocale(i18n.language, useLocale());
  return (
    <div
      className="flex items-center gap-1"
      role="group"
      aria-label={t("expenses.month.label")}
    >
      <button
        type="button"
        className={arrow}
        aria-label={t("expenses.month.previous")}
        onClick={() => onChange(addMonths(month, -1))}
      >
        <span aria-hidden="true">◀</span>
      </button>
      <span
        className="min-w-36 text-center text-sm font-medium tabular-nums"
        aria-live="polite"
      >
        {monthLabel(month, locale)}
      </span>
      <button
        type="button"
        className={arrow}
        aria-label={t("expenses.month.next")}
        disabled={month >= max}
        onClick={() => onChange(addMonths(month, 1))}
      >
        <span aria-hidden="true">▶</span>
      </button>
    </div>
  );
}
