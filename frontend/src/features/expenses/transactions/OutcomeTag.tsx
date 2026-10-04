import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban, Zap } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import type { Txn } from "../api";

/**
 * A neutral chip for an outcome. Every outcome looks alike on purpose (Brand Kit: category
 * chips are neutral); the emoji or icon and the words tell them apart, never a colour. The
 * name truncates inside the chip, so a long one never pushes the row wider.
 */
function Chip({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded bg-surface-subtle px-2 py-0.5 align-middle text-text ring-1 ring-inset ring-border">
      <span aria-hidden="true" className="emoji items-center">
        {mark}
      </span>
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * What a sorted row's outcome reads as: the emoji or icon in front, and the words. The phone
 * list wraps it in a chip; the table's picker trigger is itself the chip.
 */
export function useOutcomeParts(
  row: Txn,
  categories: Category[],
): { mark: ReactNode; text: string } | null {
  const { t, i18n } = useTranslation();
  const locale = displayLocale(i18n.language, useLocale());
  const transferMark = <ArrowLeftRight className="h-3.5 w-3.5" />;
  if (row.classification === "transfer") {
    if (!row.transfer_peer)
      return { mark: transferMark, text: t("expenses.outcome.transfer") };
    const date = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${row.transfer_peer.effective_date}T00:00:00Z`));
    return {
      mark: transferMark,
      text: t("expenses.outcome.transferTo", {
        from: row.account_name,
        to: row.transfer_peer.account_name,
        date,
      }),
    };
  }
  if (row.classification === "excluded")
    return {
      mark: <Ban className="h-3.5 w-3.5" />,
      text: t("expenses.outcome.excluded"),
    };
  const cat = categories.find((c) => c.id === row.category_id);
  if (!cat) return null;
  return {
    mark: cat.emoji,
    text: cat.archived_at
      ? t("expenses.outcome.archived", { name: cat.name })
      : cat.name,
  };
}

/** How a sorted row shows its outcome in place of (or beside) the picker. */
export function OutcomeLabel({
  row,
  categories,
}: {
  row: Txn;
  categories: Category[];
}) {
  const parts = useOutcomeParts(row, categories);
  if (!parts) return null;
  return <Chip mark={parts.mark}>{parts.text}</Chip>;
}

export function RuleBadge({ row }: { row: Txn }) {
  const { t } = useTranslation();
  if (row.triage_source !== "rule" && row.triage_source !== "transfer_match")
    return null;
  return (
    <span
      className="shrink-0"
      title={
        row.rule
          ? t("expenses.outcome.byRuleTitle", { pattern: row.rule.pattern })
          : undefined
      }
    >
      <Badge>{t("expenses.outcome.byRule")}</Badge>
    </span>
  );
}

/**
 * The table's rule column: a small muted mark on rows a rule or the transfer matcher sorted,
 * its words in the label and on hover, never in colour alone. The row's picker points at it
 * (aria-describedby), so keyboard users hear it without another tab stop.
 */
export function RuleIcon({ row, id }: { row: Txn; id: string }) {
  const { t } = useTranslation();
  let label: string;
  if (row.triage_source === "rule")
    label = row.rule
      ? t("expenses.outcome.byRuleLabel", { pattern: row.rule.pattern })
      : t("expenses.outcome.byRuleLabelNoPattern");
  else if (row.triage_source === "transfer_match")
    label = t("expenses.outcome.matchedAutomatically");
  else return null;
  return (
    <span
      id={id}
      role="img"
      aria-label={label}
      title={label}
      className="flex cursor-help justify-center text-text-muted"
    >
      <Zap aria-hidden="true" className="h-3.5 w-3.5" />
    </span>
  );
}
