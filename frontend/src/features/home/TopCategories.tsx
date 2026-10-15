import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Category } from "@/features/categories/useCategories";
import type { Summary } from "@/features/expenses/api";
import type { Colour } from "@/features/expenses/overview/chartData";
import { monthName } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { categoryShares } from "./categoryShares";

// Money still to categorise is real spending without a category yet: the neutral slate, hatched, as in
// Expenses → Overview, so it never reads as one more category.
const HATCH =
  "repeating-linear-gradient(45deg, rgb(var(--chart-other)) 0 2px, transparent 2px 6px)";

/**
 * Where most of this month's money went, as a short ranked list: each category's amount and
 * its share of the month's spending, with a bar of that share in the category's colour (the
 * shared key, as in every chart). Money still to categorise closes the list on the same scale.
 * The full breakdown lives in Expenses → Overview.
 */
export function TopCategories({
  month,
  summary,
  categories,
  colour,
}: {
  month: string;
  summary: Summary;
  categories: Category[];
  colour: (id: string) => Colour;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const { rows, toSort, more } = categoryShares(summary, categories);
  const money = (v: string) => formatMoney(v, summary.currency, locale);
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  });

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex h-full flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.categories.title")}
        description={monthName(month, vocab)}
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
      {rows.length === 0 && !toSort ? (
        <p className="grid flex-1 place-items-center py-6 text-center text-sm text-text-muted">
          {t("home.categories.empty")}
        </p>
      ) : (
        <>
          <ol className="flex flex-col gap-3">
            {rows.map((r) => (
              <Row
                key={r.categoryId}
                label={
                  <>
                    <span aria-hidden="true" className="emoji mr-1">
                      {r.emoji}
                    </span>
                    {r.label}
                  </>
                }
                amount={money(r.amount)}
                share={t("home.categories.share", {
                  share: percent.format(r.share),
                })}
                width={r.width}
                fill={colour(r.categoryId).swatch}
              />
            ))}
            {toSort && (
              <Row
                label={t("home.categories.toSort")}
                amount={money(toSort.amount)}
                width={toSort.width}
                hatch
              />
            )}
          </ol>
          {more > 0 && (
            <div className="mt-auto">
              <AppLink
                to="/expenses/overview"
                search={{ month }}
                className="link text-sm"
              >
                {t("home.categories.more", { count: more })}
              </AppLink>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Row({
  label,
  amount,
  share,
  width,
  fill,
  hatch = false,
}: {
  label: ReactNode;
  amount: string;
  share?: string;
  width: number;
  fill?: string;
  hatch?: boolean;
}) {
  return (
    <li className="flex flex-col gap-1.5 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">{label}</span>
        <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-medium tabular-nums">
            <Sensitive>{amount}</Sensitive>
          </span>
          {/* Percentages stay visible when amounts are hidden: they reveal no sum. */}
          {share && (
            <span className="text-xs tabular-nums text-text-muted">
              {share}
            </span>
          )}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="h-1.5 overflow-hidden rounded-full bg-surface-subtle"
      >
        <div
          className={`h-full rounded-full ${fill ?? ""}`}
          style={{
            width: `${width * 100}%`,
            ...(hatch ? { backgroundImage: HATCH } : {}),
          }}
        />
      </div>
    </li>
  );
}
