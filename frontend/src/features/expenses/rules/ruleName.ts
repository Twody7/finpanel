import type { TFunction } from "i18next";
import { formatMoney } from "@/shared/format";

type Named = { pattern: string; label?: string | null };
type Priced = Named & {
  amount?: { value: string; currency: string } | null;
};

/** How a rule is named to people: its name when it has one, else the text it matches. */
export const ruleName = (r: Named): string =>
  r.label?.trim() ? r.label.trim() : r.pattern;

/** A rule's amount as the entries it matches show theirs: signed. */
export const ruleAmount = (
  amount: { value: string; currency: string },
  locale: string,
): string =>
  formatMoney(amount.value, amount.currency, locale, {
    signDisplay: "exceptZero",
  });

/**
 * A rule's name that tells it apart from another on the same text: two rules may share a
 * pattern when one has an amount, so an unnamed rule with an amount carries it ("streamly at
 * −€9.99"). A name is what the person chose to call the rule, so nothing is added to it.
 */
export function ruleTitle(r: Priced, locale: string, t: TFunction): string {
  if (r.label?.trim() || !r.amount) return ruleName(r);
  return t("expenses.rules.atAmount", {
    name: r.pattern,
    amount: ruleAmount(r.amount, locale),
  });
}
