import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { IconButton } from "@/shared/ui/IconButton";
import { addMonths, monthLabel } from "./month";

type Props = {
  month: string;
  max: string;
  /** The earliest month reachable, when there is one: ‹ is disabled there. */
  min?: string;
  onChange: (month: string) => void;
  /** A guided tour's `data-tour` hook for the switcher. */
  tour?: string;
};

/**
 * The switcher's outer box. Fixed, so a long month name never moves the arrows, and shared
 * with ExpensesPage's placeholder so nothing shifts when the landing month arrives.
 */
export const MONTH_SWITCHER_BOX = "h-10 w-52 sm:w-60";

/** ‹ September 2026 ›. Later months are reachable only up to `max` (see ExpensesPage). */
export function MonthSwitcher({ month, max, min, onChange, tour }: Props) {
  const { t, i18n } = useTranslation();
  const locale = displayLocale(i18n.language, useLocale());
  return (
    <div
      className={`flex items-center gap-1 rounded-md border border-border bg-surface px-1 ${MONTH_SWITCHER_BOX}`}
      role="group"
      data-tour={tour}
      aria-label={t("expenses.month.label")}
    >
      <IconButton
        size="sm"
        label={t("expenses.month.previous")}
        disabled={min !== undefined && month <= min}
        className="disabled:hover:bg-transparent disabled:hover:text-text-muted"
        onClick={() => onChange(addMonths(month, -1))}
        icon={<ChevronLeft aria-hidden="true" className="h-4 w-4" />}
      />
      <span
        className="min-w-0 flex-1 truncate text-center text-sm font-medium tabular-nums text-text"
        aria-live="polite"
      >
        {monthLabel(month, locale)}
      </span>
      <IconButton
        size="sm"
        label={t("expenses.month.next")}
        disabled={month >= max}
        className="disabled:hover:bg-transparent disabled:hover:text-text-muted"
        onClick={() => onChange(addMonths(month, 1))}
        icon={<ChevronRight aria-hidden="true" className="h-4 w-4" />}
      />
    </div>
  );
}
