import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { negate, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import type { LucideIcon } from "lucide-react";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { TD, TH, TR } from "@/shared/ui/Table";
import type { YearMonth, YearSeries } from "./chartData";
import { monthName } from "./labels";

// Twelve money columns side by side: a tighter gutter than TD's, same row rhythm.
const cell = "px-2 py-2.5 align-middle text-right whitespace-nowrap";
const monthHead =
  "px-2 text-right align-top text-xs font-medium text-text-muted whitespace-nowrap";
const last = "pr-4 sm:pr-5";
// The category column stays put while the months scroll under it, so it needs the card's
// own colour; its inset matches the card padding so it lines up with the heading.
const sticky = "sticky left-0 z-[1] bg-surface pl-4 text-left sm:pl-5";
const empty = <span className="text-text-muted">—</span>;

/**
 * Each category's spending month by month (a calendar year on the Dashboard), with each
 * month's total and income below. The swatches use the shared colour key; a category outside
 * it takes the "other" slate. A year with nothing categorised as spending says so, so the
 * year switcher in `actions` stays within reach.
 */
export function YearTable({
  months,
  currency,
  categories,
  series,
  title,
  icon,
  actions,
  emptyText,
  className = "",
}: {
  months: YearMonth[];
  currency: string;
  categories: Category[];
  series: YearSeries;
  title: string;
  /** The tile before the title: the icon of the page the figures come from. */
  icon?: LucideIcon;
  /** The header's right side: the Dashboard's year switcher. */
  actions?: ReactNode;
  /** Said in place of the table when nothing was spent in the months. */
  emptyText: string;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  // Every cell is a total (a category's month, a month's spending or income), so all of them
  // blur under "Hide amounts"; the dashes for empty months stay, they give nothing away.
  const money = (a: string) => (
    <Sensitive>{formatMoney(a, currency, locale)}</Sensitive>
  );
  // One calendar year: its number is in the header, so the columns name the months only.
  const head = (m: string) => monthName(m, vocab, "short");

  // Spend per category and month, positive when money left the household.
  const spend = new Map<string, Map<string, string>>();
  for (const m of months)
    for (const { category_id, total } of m.categories) {
      const row = spend.get(category_id) ?? new Map<string, string>();
      row.set(m.month, negate(total));
      spend.set(category_id, row);
    }
  const rows = categories
    .filter((c) => c.kind !== "income" && spend.has(c.id))
    .filter((c) => [...spend.get(c.id)!.values()].some((v) => sign(v) !== 0));
  const lastCol = months.length - 1;

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} overflow-hidden pb-2 ${className}`}
    >
      <SectionHeader
        titleId={headingId}
        title={title}
        icon={icon}
        actions={actions}
        className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
      />
      {rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-text-muted sm:px-5">
          {emptyText}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table
            aria-label={title}
            className="w-full min-w-[80rem] table-fixed text-sm"
          >
            <colgroup>
              <col className="w-48" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={`${TH} ${sticky} align-top`}>
                  <div className="flex h-10 items-center">
                    {t("expenses.overview.category")}
                  </div>
                </th>
                {months.map((m, i) => (
                  <th
                    key={m.month}
                    scope="col"
                    className={`${monthHead} ${i === lastCol ? last : ""}`}
                  >
                    {/* Month names share one line; an imported badge hangs below its own. */}
                    <div className="flex h-10 items-center justify-end">
                      {head(m.month)}
                    </div>
                    {m.source === "imported" && (
                      <div className="-mt-1 mb-2 flex justify-end">
                        <Badge>{t("expenses.overview.imported")}</Badge>
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={TR}>
                  <th scope="row" className={`${TD} ${sticky} font-normal`}>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-sm ${series.colour(c.id).swatch}`}
                      />
                      <span aria-hidden="true" className="emoji">
                        {c.emoji}
                      </span>
                      <span className="truncate">{c.name}</span>
                    </span>
                  </th>
                  {months.map((m, i) => {
                    const v = spend.get(c.id)?.get(m.month);
                    return (
                      <td
                        key={m.month}
                        className={`${cell} ${i === lastCol ? last : ""}`}
                      >
                        {v && sign(v) !== 0 ? money(v) : empty}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-border-strong font-semibold">
                <th scope="row" className={`${TD} ${sticky}`}>
                  {t("expenses.overview.total")}
                </th>
                {months.map((m, i) => (
                  <td
                    key={m.month}
                    className={`${cell} ${i === lastCol ? last : ""}`}
                  >
                    {m.source === "empty" ? empty : money(m.spent)}
                  </td>
                ))}
              </tr>
              <tr className={`${TR} text-text-muted`}>
                <th scope="row" className={`${TD} ${sticky} font-normal`}>
                  {t("expenses.overview.income")}
                </th>
                {months.map((m, i) => (
                  <td
                    key={m.month}
                    className={`${cell} ${i === lastCol ? last : ""}`}
                  >
                    {m.source === "empty" || sign(m.income) === 0
                      ? "—"
                      : money(m.income)}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
