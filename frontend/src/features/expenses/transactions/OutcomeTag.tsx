import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ArrowLeftRight, Ban, Zap } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale } from "@/shared/format";
import { Tooltip } from "@/shared/ui/Tooltip";
import type { Tracker } from "@/features/trackers/api";
import type { Txn } from "../api";
import { trackerFacts, type TrackerFacts } from "./trackerRows";
import { ruleName } from "../rules/ruleName";

/**
 * A tracker's name before its category, in a chip that is a flex row. It sizes to its text
 * and gives way first, only once the chip runs out of room (a percentage cap of a chip that
 * sizes itself always cut it); then the category's name truncates too. Its "›" never goes,
 * so a cut name still reads as a tracker's. A name of a few letters doesn't shrink at all.
 */
export function TrackerPrefix({
  name,
  title,
}: {
  name: string;
  title?: string;
}) {
  return (
    <>
      <span
        className={`truncate ${name.length > 3 ? "min-w-[1.5rem] shrink-[1000]" : "shrink-0"}`}
        title={title}
      >
        {name}
      </span>
      {/* The flex gap stands for the space before it; the space is for the words. */}
      <span className="-ml-0.5 shrink-0">{" ›"}</span>
    </>
  );
}

/**
 * A neutral chip for an outcome. Every outcome looks alike on purpose (Brand Kit: category
 * chips are neutral); the emoji or icon and the words tell them apart, never a colour. The
 * name truncates inside the chip, so a long one never pushes the row wider; in a flex line
 * the chip itself shrinks (`min-w-0`) rather than being cut whole.
 */
function Chip({
  mark,
  prefix,
  title,
  children,
}: {
  mark: ReactNode;
  prefix?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded bg-surface-subtle px-2 py-0.5 align-middle text-text ring-1 ring-inset ring-border"
    >
      {prefix && <TrackerPrefix name={prefix} />}
      <span aria-hidden="true" className="emoji shrink-0 items-center">
        {mark}
      </span>
      <span className="min-w-0 truncate">{children}</span>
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
  /** Given, a tracker's category is read with its tracker's name in front; a tracker's own
   *  page leaves it out (the page is the tracker). */
  trackers?: Tracker[],
): {
  mark: ReactNode;
  text: string;
  /** The tracker's name, shown before the category. */
  prefix?: string;
  /** The whole outcome in words, for a chip that truncates. */
  title: string;
} | null {
  const { t, i18n } = useTranslation();
  const locale = displayLocale(i18n.language, useLocale());
  const transferMark = <ArrowLeftRight className="h-3.5 w-3.5" />;
  if (row.classification === "transfer") {
    if (!row.transfer_peer)
      return {
        mark: transferMark,
        text: t("expenses.outcome.transfer"),
        title: t("expenses.outcome.transfer"),
      };
    const date = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${row.transfer_peer.effective_date}T00:00:00Z`));
    const text = t("expenses.outcome.transferTo", {
      from: row.account_name,
      to: row.transfer_peer.account_name,
      date,
    });
    return { mark: transferMark, text, title: text };
  }
  if (row.classification === "excluded")
    return {
      mark: <Ban className="h-3.5 w-3.5" />,
      text: t("expenses.outcome.excluded"),
      title: t("expenses.outcome.excluded"),
    };
  const cat = categories.find((c) => c.id === row.category_id);
  if (!cat) return null;
  const text = cat.archived_at
    ? t("expenses.outcome.archived", { name: cat.name })
    : cat.name;
  const tracker = cat.tracker_id
    ? trackers?.find((tr) => tr.id === cat.tracker_id)
    : undefined;
  if (!tracker) return { mark: cat.emoji, text, title: text };
  const under = trackerFacts(row, categories, trackers ?? []).countsUnder;
  return {
    mark: cat.emoji,
    text,
    prefix: tracker.name,
    title:
      `${tracker.name} › ${text}` +
      (under
        ? ` · ${t("expenses.outcome.countsUnder", { category: `${under.emoji} ${under.name}` })}`
        : ""),
  };
}

/** How a sorted row shows its outcome in place of (or beside) the picker. */
export function OutcomeLabel({
  row,
  categories,
  trackers,
}: {
  row: Txn;
  categories: Category[];
  trackers?: Tracker[];
}) {
  const parts = useOutcomeParts(row, categories, trackers);
  if (!parts) return null;
  return (
    <Chip mark={parts.mark} prefix={parts.prefix} title={parts.title}>
      {parts.text}
    </Chip>
  );
}

export type SetBy = { description: string; tooltip: string; cell: string };

/**
 * The words for an outcome a rule or the transfer matcher set: the sentence assistive tech
 * hears on the picker, and the mouse's tooltip on the lightning. Null for a row
 * categorised by hand, or not at all.
 */
export function setByWords(row: Txn, t: TFunction): SetBy | null {
  if (row.status === "pending") return null;
  if (row.triage_source === "transfer_match") {
    const auto = t("expenses.outcome.matchedAutomatically");
    return {
      description: auto,
      tooltip: auto,
      cell: auto,
    };
  }
  if (row.triage_source === "plan") {
    const words = t("expenses.outcome.matchedByPlan");
    return { description: words, tooltip: words, cell: words };
  }
  if (row.triage_source !== "rule") return null;
  // An undone snapshot can bring a rule back without its pattern until the next fetch.
  // The rule goes by its name when it has one.
  const pattern = row.rule ? ruleName(row.rule) : undefined;
  return {
    description: pattern
      ? t("expenses.outcome.byRuleLabel", { pattern })
      : t("expenses.outcome.byRuleLabelNoPattern"),
    tooltip: pattern
      ? t("expenses.outcome.byRuleLabel", { pattern })
      : t("expenses.outcome.byRuleLabelNoPattern"),
    // Heard after the column's name: "By rule, edp".
    cell: pattern || t("expenses.outcome.byRuleLabelNoPattern"),
  };
}

export function useSetBy(row: Txn): SetBy | null {
  const { t } = useTranslation();
  return setByWords(row, t);
}

/**
 * The lightning in the table's By rule column: a rule or the transfer matcher set this row.
 * The Rules tab wears the same mark. The mouse gets the pattern, and where to change it, on
 * hover, over a 24px target; assistive tech hears the pattern after the column's name, and
 * the keyboard finds the rule named in the row menu.
 */
export function SetByBadge({ words }: { words: SetBy }) {
  return (
    <>
      <Tooltip label={words.tooltip} side="top" hoverOnly>
        <span
          aria-hidden="true"
          data-testid="set-automatically"
          className="inline-flex size-6 items-center justify-center text-text-muted"
        >
          <Zap className="h-3.5 w-3.5" />
        </span>
      </Tooltip>
      <span className="sr-only">{words.cell}</span>
    </>
  );
}

/** The phone list's lightning: no hover there, so its words go to assistive tech only. */
export function RuleBadge({ row }: { row: Txn }) {
  const words = useSetBy(row);
  if (!words) return null;
  return (
    <span className="flex shrink-0 items-center text-text-muted">
      <Zap aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">{words.description}</span>
    </span>
  );
}

/**
 * Whether a row's amount is green: income (`amountTone`), booked, counted in the month it
 * is listed in, and in Expenses' totals. Transfers and exclusions are no income; pending
 * entries and those counted elsewhere or nowhere step back.
 */
export function amountGreen(
  row: Txn,
  categories: Category[],
  facts: TrackerFacts,
): boolean {
  return (
    amountTone(row, categories).income &&
    row.status !== "pending" &&
    !row.counted_elsewhere &&
    !facts.notCounted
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
