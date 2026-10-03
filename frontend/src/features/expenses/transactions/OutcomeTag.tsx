import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban } from "lucide-react";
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

/** How a sorted row shows its outcome in place of (or beside) the picker. */
export function OutcomeLabel({
  row,
  categories,
}: {
  row: Txn;
  categories: Category[];
}) {
  const { t, i18n } = useTranslation();
  const locale = displayLocale(i18n.language, useLocale());
  const transferMark = <ArrowLeftRight className="h-3.5 w-3.5" />;
  if (row.classification === "transfer") {
    if (!row.transfer_peer)
      return <Chip mark={transferMark}>{t("expenses.outcome.transfer")}</Chip>;
    const date = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${row.transfer_peer.effective_date}T00:00:00Z`));
    return (
      <Chip mark={transferMark}>
        {t("expenses.outcome.transferTo", {
          from: row.account_name,
          to: row.transfer_peer.account_name,
          date,
        })}
      </Chip>
    );
  }
  if (row.classification === "excluded")
    return (
      <Chip mark={<Ban className="h-3.5 w-3.5" />}>
        {t("expenses.outcome.excluded")}
      </Chip>
    );
  const cat = categories.find((c) => c.id === row.category_id);
  if (!cat) return null;
  const name = cat.archived_at
    ? t("expenses.outcome.archived", { name: cat.name })
    : cat.name;
  return <Chip mark={cat.emoji}>{name}</Chip>;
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

/** Plain muted second line for the date cell; takes no extra row height beside the picker. */
export function RuleNote({ row }: { row: Txn }) {
  const { t } = useTranslation();
  if (row.triage_source !== "rule" && row.triage_source !== "transfer_match")
    return null;
  return (
    <span
      role="note"
      aria-label={
        row.rule
          ? t("expenses.outcome.byRuleLabel", { pattern: row.rule.pattern })
          : t("expenses.outcome.byRuleLabelNoPattern")
      }
      title={
        row.rule
          ? t("expenses.outcome.byRuleTitle", { pattern: row.rule.pattern })
          : undefined
      }
      className="block cursor-help pl-[1.1em] text-xs leading-4 text-text-muted"
    >
      {t("expenses.outcome.byRule")}
    </span>
  );
}
