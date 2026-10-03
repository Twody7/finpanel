import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Category } from "@/features/categories/useCategories";
import type { Summary } from "@/features/expenses/api";
import { monthBars } from "@/features/expenses/overview/chartData";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";

const SHOWN = 5;

/**
 * Where most of this month's money went, as a short ranked list. The full breakdown lives in
 * Expenses → Overview; this only answers "what are the big ones" and links there.
 */
export function TopCategories({
  month,
  summary,
  categories,
}: {
  month: string;
  summary: Summary;
  categories: Category[];
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const bars = monthBars(summary, categories).bars.slice(0, SHOWN);
  // Rescaled to the biggest shown, so the first bar always fills its track.
  const top = bars[0]?.ratio || 1;

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.categories.title")}
        actions={
          <AppLink
            to="/expenses/overview"
            search={{ month }}
            className="link text-sm"
          >
            {t("home.categories.overview")}
          </AppLink>
        }
      />
      {bars.length === 0 ? (
        <p className="py-6 text-center text-sm text-text-muted">
          {t("home.categories.empty")}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {bars.map((b) => (
            <li key={b.categoryId} className="flex flex-col gap-1.5 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate">
                  <span aria-hidden="true" className="emoji mr-1">
                    {b.emoji}
                  </span>
                  {b.label}
                </span>
                <span className="font-medium tabular-nums">
                  {formatMoney(b.amount, summary.currency, locale)}
                </span>
              </div>
              <div
                aria-hidden="true"
                className="h-1.5 overflow-hidden rounded-full bg-surface-subtle"
              >
                <div
                  className="h-full rounded-full bg-chart-1"
                  style={{ width: `${(b.ratio / top) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
