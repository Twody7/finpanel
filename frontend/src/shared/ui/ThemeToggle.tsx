import { useTranslation } from "react-i18next";
import { useTheme } from "@/app/theme";

export function ThemeToggle() {
  const { t } = useTranslation();
  const { theme, toggle } = useTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t("nav.toggleTheme")}
      className="rounded px-2 py-1 text-sm hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    >
      {theme === "dark" ? "🌙" : "☀️"}
    </button>
  );
}
