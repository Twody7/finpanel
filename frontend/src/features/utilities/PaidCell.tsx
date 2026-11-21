import { useTranslation } from "react-i18next";
import { FileSpreadsheet } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { monthLabel } from "@/features/expenses/month";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { UtilityMonthOut } from "./api";

export const DASH = <span className="text-text-muted">—</span>;

/**
 * One month's Paid (UX §6): from Expenses, a link to exactly the entries it sums (or, for a
 * month Expenses imported, to that month); from the sheet, the amount with the sheet mark;
 * none in a month Expenses covers, a dash whose tip says nothing is categorised there yet.
 * A month still to come is blank.
 */
export function PaidCell({
  month,
  categoryId,
  name,
  currency,
  covered,
  future,
}: {
  month: UtilityMonthOut;
  categoryId: string;
  /** The utility's name, for the tip. */
  name: string;
  currency: string;
  /** Expenses has entries or an import for this month. */
  covered: boolean;
  future: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [hidden] = useHideAmounts();
  if (future) return null;
  const { paid, paid_source: source } = month;
  if (paid === null || source === null)
    return covered ? (
      <InfoTip
        tip={t("utilities.paid.nothing", {
          name,
          month: monthName(month.month, vocab, "short"),
        })}
      >
        <span className="text-text-muted">—</span>
      </InfoTip>
    ) : (
      DASH
    );
  const money = formatMoney(paid, currency, locale);
  if (source === "sheet")
    return (
      <span className="inline-flex items-center justify-end gap-1">
        <FileSpreadsheet
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-text-muted"
        />
        <Sensitive>{money}</Sensitive>
        <span className="sr-only">{t("utilities.paid.fromSheet")}</span>
      </span>
    );
  // A live month lists the category's entries it sums; an imported one opens the month,
  // whose summary card carries the imported figure.
  const search: Record<string, string> =
    source === "expenses_live"
      ? { month: month.month, view: "all", category: categoryId }
      : { month: month.month };
  return (
    <AppLink
      to="/expenses/transactions"
      search={search}
      className="link tabular-nums"
      aria-label={t("utilities.paid.link", {
        month: monthLabel(month.month, vocab),
        amount: hidden ? t("common.amountHidden") : money,
      })}
    >
      <Sensitive>{money}</Sensitive>
    </AppLink>
  );
}
