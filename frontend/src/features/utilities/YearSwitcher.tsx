import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/shared/ui/IconButton";

/** The switcher's box: fixed, so the header keeps its height while the years load. */
export const YEAR_SWITCHER_BOX = "h-10 w-36";

const DISABLED = "disabled:hover:bg-transparent disabled:hover:text-text-muted";

/**
 * ‹ 2026 ›: Expenses' month switcher, a year at a time, within the years that have
 * something (`min`) up to the current one (`max`). With one year both arrows are disabled
 * and the box stays.
 */
export function YearSwitcher({
  year,
  min,
  max,
  onChange,
}: {
  year: number;
  min: number;
  max: number;
  onChange: (year: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`flex items-center gap-1 rounded-md border border-border bg-surface px-1 ${YEAR_SWITCHER_BOX}`}
      role="group"
      aria-label={t("utilities.year.label")}
    >
      <IconButton
        size="sm"
        label={t("utilities.year.previous")}
        disabled={year <= min}
        className={DISABLED}
        onClick={() => onChange(year - 1)}
        icon={<ChevronLeft aria-hidden="true" className="h-4 w-4" />}
      />
      <span
        className="min-w-0 flex-1 text-center text-sm font-medium tabular-nums text-text"
        aria-live="polite"
      >
        {year}
      </span>
      <IconButton
        size="sm"
        label={t("utilities.year.next")}
        disabled={year >= max}
        className={DISABLED}
        onClick={() => onChange(year + 1)}
        icon={<ChevronRight aria-hidden="true" className="h-4 w-4" />}
      />
    </div>
  );
}
