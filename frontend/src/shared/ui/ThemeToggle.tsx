import { useTranslation } from "react-i18next";
import { Moon, Sun } from "lucide-react";
import { useTheme, type Theme } from "@/app/theme";
import { useMediaQuery } from "@/shared/useMediaQuery";

const OPTIONS: { value: Theme; key: string; Icon: typeof Sun }[] = [
  { value: "light", key: "nav.themeLight", Icon: Sun },
  { value: "dark", key: "nav.themeDark", Icon: Moon },
];

/**
 * Light / Dark as one segmented control. With nothing chosen yet the app follows the OS
 * (theme.js and the stylesheet still do), and the control shows whichever of the two that
 * currently is; the first click makes the choice stick. Radio semantics: one of two, arrow
 * keys move between them, and each option names itself rather than relying on its icon.
 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const osDark = useMediaQuery("(prefers-color-scheme: dark)");
  const effective: Theme = theme ?? (osDark ? "dark" : "light");
  return (
    <div
      role="radiogroup"
      aria-label={t("nav.theme")}
      className="inline-flex gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
    >
      {OPTIONS.map(({ value, key, Icon }) => {
        const checked = effective === value;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={compact ? t(key) : undefined}
            title={t(key)}
            onClick={() => setTheme(value)}
            className={`inline-flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-[calc(var(--radius-md)-3px)] px-2.5 text-xs font-medium transition-colors ${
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
