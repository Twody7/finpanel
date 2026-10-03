import { useTranslation } from "react-i18next";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type Theme } from "@/app/theme";

const OPTIONS: { value: Theme | null; key: string; Icon: typeof Sun }[] = [
  { value: null, key: "nav.themeSystem", Icon: Monitor },
  { value: "light", key: "nav.themeLight", Icon: Sun },
  { value: "dark", key: "nav.themeDark", Icon: Moon },
];

/**
 * System / Light / Dark as one segmented control. A two-state sun/moon toggle had no way back
 * to following the OS once either was chosen. Radio semantics: one choice of three, arrow
 * keys move between them, and each option names itself rather than relying on its icon.
 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label={t("nav.theme")}
      className="inline-flex rounded-md border border-border bg-surface-subtle p-0.5"
    >
      {OPTIONS.map(({ value, key, Icon }) => {
        const checked = theme === value;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={compact ? t(key) : undefined}
            title={t(key)}
            onClick={() => setTheme(value)}
            className={`inline-flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded px-2 text-xs font-medium transition-colors ${
              checked
                ? "bg-surface text-text shadow-sm ring-1 ring-border"
                : "text-text-muted hover:text-text"
            }`}
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
            {!compact && <span>{t(key)}</span>}
          </button>
        );
      })}
    </div>
  );
}
