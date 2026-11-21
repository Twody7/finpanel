import { useTranslation } from "react-i18next";

/**
 * A month header that picks the summary's month (owner's choice 3): a real, compact button
 * with the 3-letter month, pressed on the summary's month. Pressed is a primary border and
 * tint plus `aria-pressed`, never colour alone; the column or row carries its own bar too.
 */
export function MonthButton({
  short,
  long,
  pressed,
  onClick,
}: {
  /** "Mar", as the header shows it. */
  short: string;
  /** "March 2026", for the accessible name. */
  long: string;
  pressed: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={t("utilities.table.compare", { month: long })}
      onClick={onClick}
      className={`h-7 rounded-md border px-2 text-sm font-medium tabular-nums transition-colors ${
        pressed
          ? "border-primary bg-primary/10 text-text"
          : "border-border bg-surface text-text hover:bg-surface-subtle"
      }`}
    >
      {short}
    </button>
  );
}
