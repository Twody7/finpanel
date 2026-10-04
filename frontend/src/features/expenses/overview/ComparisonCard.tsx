import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { add, negate } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { netTone } from "@/shared/tone";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { TD, TH, TR } from "@/shared/ui/Table";
import { useSummary } from "../api";
import { addMonths, monthLabel } from "../month";

/**
 * This month against the same month a year earlier. The difference is always signed, so a
 * rise or a fall reads without colour; it stays in the body colour because "more" is bad
 * for spending and good for income, and one colour cannot mean both. Net itself is a result,
 * not a change, so its two figures take the net colour. Every figure blurs under "Hide amounts".
 */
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
  const amount = "text-right whitespace-nowrap tabular-nums";
  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("expenses.overview.comparison", {
          month: monthLabel(previous, vocab),
        })}
      />
      {empty ? (
        <p className="py-6 text-center text-sm text-text-muted">
          {t("expenses.overview.noComparison")}
        </p>
      ) : (
        <div className="-mx-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <td className={TH} />
                <th scope="col" className={`${TH} text-right`}>
                  {t("expenses.overview.thisMonth")}
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  {t("expenses.overview.lastYear")}
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  {t("expenses.overview.difference")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                // Net is the result of the two rows above it: set apart like a total.
                const total = r.key === "net";
                return (
                  <tr
                    key={r.key}
                    className={
                      total ? "border-t border-border-strong font-semibold" : TR
                    }
                  >
                    <th
                      scope="row"
                      className={`${TD} text-left ${total ? "font-semibold" : "font-medium"}`}
                    >
                      {t(`expenses.overview.${r.key}`)}
                    </th>
                    <td
                      className={`${TD} ${amount} ${total ? netTone(r.now) : ""}`}
                    >
                      <Sensitive>
                        {money(r.now, total ? "exceptZero" : undefined)}
                      </Sensitive>
                    </td>
                    <td
                      className={`${TD} ${amount} ${total ? netTone(r.before) : ""}`}
                    >
                      <Sensitive>
                        {money(r.before, total ? "exceptZero" : undefined)}
                      </Sensitive>
                    </td>
                    <td className={`${TD} ${amount}`}>
                      <Sensitive>
                        {money(add(r.now, negate(r.before)), "exceptZero")}
                      </Sensitive>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
