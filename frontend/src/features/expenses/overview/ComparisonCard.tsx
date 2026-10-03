import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { add, negate } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useSummary } from "../api";
import { addMonths, monthLabel } from "../month";
import { CARD } from "./labels";

export function ComparisonCard({ month }: { month: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const previous = addMonths(month, -12);
  const now = useSummary(month);
  const before = useSummary(previous);
  if (!now.data || !before.data) return null;
  const a = now.data;
  const b = before.data;
  const empty = b.booked === 0 && b.categories.length === 0;
  const rows = [
    { key: "spent", now: a.spent, before: b.spent },
    { key: "income", now: a.income, before: b.income },
    { key: "net", now: a.net, before: b.net },
  ];
  const money = (x: string, signDisplay?: "exceptZero") =>
    formatMoney(x, a.currency, locale, { signDisplay });
  return (
    <section aria-labelledby={headingId} className={CARD}>
      <h2 id={headingId} className="mb-3 text-base font-semibold">
        {t("expenses.overview.comparison", {
          month: monthLabel(previous, vocab),
        })}
      </h2>
      {empty ? (
        <p className="text-sm text-text-muted">
          {t("expenses.overview.noComparison")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-text-muted">
                <td className="py-1 pr-3" />
                <th scope="col" className="px-3 py-1 text-right font-medium">
                  {t("expenses.overview.thisMonth")}
                </th>
                <th scope="col" className="px-3 py-1 text-right font-medium">
                  {t("expenses.overview.lastYear")}
                </th>
                <th scope="col" className="py-1 pl-3 text-right font-medium">
                  {t("expenses.overview.difference")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-text-muted/20">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                    {t(`expenses.overview.${r.key}`)}
                  </th>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {money(r.now)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {money(r.before)}
                  </td>
                  <td className="py-1.5 pl-3 text-right tabular-nums">
                    {money(add(r.now, negate(r.before)), "exceptZero")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
