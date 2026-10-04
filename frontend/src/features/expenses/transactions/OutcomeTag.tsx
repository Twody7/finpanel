import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ArrowLeftRight, Ban } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Tooltip } from "@/shared/ui/Tooltip";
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

export type SetBy = { badge: string; description: string; tooltip: string };

/**
 * The words for an outcome a rule or the transfer matcher set: the badge's own word, the
 * sentence assistive tech hears on the picker, and the mouse's tooltip. Null for a row
 * categorised by hand, or not at all.
 */
export function setByWords(row: Txn, t: TFunction): SetBy | null {
  if (row.status === "pending") return null;
  if (row.triage_source === "transfer_match") {
    const auto = t("expenses.outcome.matchedAutomatically");
    return {
      badge: t("expenses.outcome.auto"),
      description: auto,
      tooltip: auto,
    };
  }
  if (row.triage_source !== "rule") return null;
  // An undone snapshot can bring a rule back without its pattern until the next fetch.
  const pattern = row.rule?.pattern;
  return {
    badge: t("expenses.outcome.byRule"),
    description: pattern
      ? t("expenses.outcome.byRuleLabel", { pattern })
      : t("expenses.outcome.byRuleLabelNoPattern"),
    tooltip: pattern
      ? t("expenses.outcome.byRuleTooltip", { pattern })
      : t("expenses.outcome.byRuleLabelNoPattern"),
  };
}

export function useSetBy(row: Txn): SetBy | null {
  const { t } = useTranslation();
  return setByWords(row, t);
}

// A badge sized down to sit inside a 32px chip: 20px tall, 11px words. The overrides reach
// into Badge's own span, which takes no className.
const SMALL =
  "flex [&>span]:h-5 [&>span]:px-1.5 [&>span]:py-0 [&>span]:text-[11px]";

/**
 * The Rule (or Auto) badge inside the table's category chip. Its words reach assistive tech
 * through the picker's description; the mouse gets the pattern, and where to change it, on
 * hover.
 */
export function SetByBadge({
  words,
}: {
  words: { badge: string; tooltip: string };
}) {
  return (
    <Tooltip label={words.tooltip} side="top" hoverOnly>
      <span className={SMALL}>
        <Badge>{words.badge}</Badge>
      </span>
    </Tooltip>
  );
}

/** The phone list's Rule (or Auto) badge: the sheet spells out which rule. */
export function RuleBadge({ row }: { row: Txn }) {
  const words = useSetBy(row);
  if (!words) return null;
  return (
    <span className="shrink-0">
      <Badge>{words.badge}</Badge>
    </span>
  );
}

/**
 * How a row's amount reads. The bank's sign is kept and explained, never flipped: green only
 * for money in that is income (under an income category, or not categorised yet). Money in
 * under an expense is a refund and money out under income a reversal - body colour, with
 * the word beside the amount. Transfers and exclusions are neither.
 */
export function amountTone(
  row: Txn,
  categories: Category[],
): { income: boolean; against: "refund" | "reversal" | null } {
  const direction = sign(row.amount);
  if (row.classification === null)
    return { income: direction > 0, against: null };
  if (row.classification !== "categorised")
    return { income: false, against: null };
  const kind = categories.find((c) => c.id === row.category_id)?.kind;
  if (direction > 0)
    return kind === "expense"
      ? { income: false, against: "refund" }
      : { income: true, against: null };
  return {
    income: false,
    against: direction < 0 && kind === "income" ? "reversal" : null,
  };
}
