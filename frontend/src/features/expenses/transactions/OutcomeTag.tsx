import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import type { Txn } from "../api";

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
  if (row.classification === "transfer") {
    if (!row.transfer_peer)
      return <span>⇄ {t("expenses.outcome.transfer")}</span>;
    const date = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${row.transfer_peer.effective_date}T00:00:00Z`));
    return (
      <span>
        {t("expenses.outcome.transferTo", {
          from: row.account_name,
          to: row.transfer_peer.account_name,
          date,
        })}
      </span>
    );
  }
  if (row.classification === "excluded")
    return (
      <span className="text-text-muted">
        ⊘ {t("expenses.outcome.excluded")}
      </span>
    );
  const cat = categories.find((c) => c.id === row.category_id);
  if (!cat) return null;
  const name = cat.archived_at
    ? t("expenses.outcome.archived", { name: cat.name })
    : cat.name;
  return (
    <span>
      {cat.emoji} {name}
    </span>
  );
}

export function RuleBadge({ row }: { row: Txn }) {
  const { t } = useTranslation();
  if (row.triage_source !== "rule" && row.triage_source !== "transfer_match")
    return null;
  return (
    <span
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
