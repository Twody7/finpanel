import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { negate, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import type { Year } from "../api";
import type { YearSeries } from "./chartData";
import { CARD, monthName } from "./labels";

const cell = "px-2 py-1.5 text-right tabular-nums whitespace-nowrap";
const sticky = "sticky left-0 bg-surface-muted px-3 py-1.5 text-left";

export function YearTable({
  year,
  categories,
  series,
}: {
  year: Year;
  categories: Category[];
  series: YearSeries;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const money = (a: string) => formatMoney(a, year.currency, locale);

  // Spend per category and month, positive when money left the household.
  const spend = new Map<string, Map<string, string>>();
  for (const m of year.months)
    for (const { category_id, total } of m.categories) {
      const row = spend.get(category_id) ?? new Map<string, string>();
      row.set(m.month, negate(total));
      spend.set(category_id, row);
    }
  const rows = categories
    .filter((c) => c.kind !== "income" && spend.has(c.id))
    .filter((c) => [...spend.get(c.id)!.values()].some((v) => sign(v) !== 0));

  return (
    <section aria-labelledby={headingId} className={`${CARD} xl:col-span-2`}>
      <h2 id={headingId} className="mb-3 text-base font-semibold">
        {t("expenses.overview.yearTable", { year: year.year })}
      </h2>
      <div className="overflow-x-auto">
        <table
          aria-label={t("expenses.overview.yearTable", { year: year.year })}
          className="w-full min-w-[68rem] table-fixed text-sm"
        >
          <colgroup>
            <col className="w-44" />
          </colgroup>
          <thead>
            <tr className="text-text-muted">
              <th scope="col" className={`${sticky} font-medium`}>
                {t("expenses.overview.category")}
              </th>
              {year.months.map((m) => (
                <th
                  key={m.month}
                  scope="col"
                  className="px-2 py-1.5 text-right font-medium"
                >
                  <div>{monthName(m.month, vocab, "short")}</div>
                  {m.source === "imported" && (
                    <Badge>{t("expenses.overview.imported")}</Badge>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className="border-t border-text-muted/20">
                <th scope="row" className={`${sticky} font-normal`}>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-sm ${series.colour(c.id).swatch}`}
                    />
                    <span aria-hidden="true">{c.emoji}</span>
                    <span className="truncate">{c.name}</span>
                  </span>
                </th>
                {year.months.map((m) => {
                  const v = spend.get(c.id)?.get(m.month);
                  return (
                    <td key={m.month} className={cell}>
                      {v && sign(v) !== 0 ? money(v) : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-text-muted/40 font-medium">
              <th scope="row" className={sticky}>
                {t("expenses.overview.total")}
              </th>
              {year.months.map((m) => (
                <td key={m.month} className={cell}>
                  {m.source === "empty" ? "—" : money(m.spent)}
                </td>
              ))}
            </tr>
            <tr className="text-text-muted">
              <th scope="row" className={`${sticky} font-normal`}>
                {t("expenses.overview.income")}
              </th>
              {year.months.map((m) => (
                <td key={m.month} className={cell}>
                  {m.source === "empty" || sign(m.income) === 0
                    ? "—"
                    : money(m.income)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
