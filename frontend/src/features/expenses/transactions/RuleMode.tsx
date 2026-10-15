import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Button } from "@/shared/ui/Button";
import type { Rule } from "../api";
import { monthLabel } from "../month";
import { ruleAmount, ruleName } from "../rules/ruleName";
import type { ExpensesSearch } from "../search";

/**
 * Rule mode: the Transactions tab lists the entries a rule set in one year, the list the
 * Rules tab's "Matched this year" count counted. `month` is the month it was opened from.
 */
export type RuleMode = { rule: Rule; year: number };

/**
 * "14 entries matched by “Flat rent” in 2026". An unnamed rule with an amount carries it, as
 * the Rules tab does, so two rules on one text read apart.
 */
export function ruleModeTitle(
  { rule, year }: RuleMode,
  count: number,
  locale: string,
  t: TFunction,
): string {
  return !rule.label?.trim() && rule.amount
    ? t("expenses.ruleMode.titleAmount", {
        count,
        name: rule.pattern,
        amount: ruleAmount(rule.amount, locale),
        year,
      })
    : t("expenses.ruleMode.title", { count, name: ruleName(rule), year });
}

/**
 * The way out of rule mode, back to the month it was opened from. Its usual view follows, as
 * on any arrival (TransactionsTab's landing view). The browser's Back does the same.
 */
export function BackToMonth({
  month,
  size = "sm",
}: {
  month: string;
  /** "sm" in the table's toolbar; "md" in an empty state; "touch" (44px) on the phone list. */
  size?: "sm" | "md" | "touch";
}) {
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
  const navigate = useNavigate();
  return (
    <Button
      variant="secondary"
      size={size === "sm" ? "sm" : "md"}
      className={`shrink-0 ${size === "touch" ? "min-h-11" : ""}`}
      icon={<ArrowLeft aria-hidden="true" className="h-4 w-4" />}
      onClick={() =>
        void navigate({
          to: ".",
          // Back undoes the step into rule mode: the button and the browser's Back leave
          // the same history, so neither returns to the list the other left.
          replace: true,
          search: (prev: ExpensesSearch) => ({
            ...prev,
            month,
            rule: undefined,
            year: undefined,
            view: undefined,
          }),
        })
      }
    >
      {t("expenses.ruleMode.back", { month: monthLabel(month, words) })}
    </Button>
  );
}
