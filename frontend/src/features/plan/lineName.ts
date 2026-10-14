import type { TFunction } from "i18next";
import { ruleTitle } from "@/features/expenses/rules/ruleName";

type RuleLine = {
  /** The rule's name when `named`, else its pattern. */
  label: string;
  named?: boolean;
  rule_amount?: { value: string; currency: string } | null;
};

/**
 * An income or bill named as the Rules table names its rule: two unnamed rules on one text
 * carry their amounts ("streamly at −€9.99"), so the plan never lists two identical lines.
 */
export const lineName = (
  line: RuleLine,
  locale: string,
  t: TFunction,
): string =>
  ruleTitle(
    {
      pattern: line.label,
      label: line.named ? line.label : null,
      amount: line.rule_amount,
    },
    locale,
    t,
  );
