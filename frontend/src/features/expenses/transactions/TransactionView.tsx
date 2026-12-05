import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import type { Tracker } from "@/features/trackers/api";
import { Badge } from "@/shared/ui/Badge";
import { DetailList } from "@/shared/ui/DetailList";
import { RowViewDialog } from "@/shared/ui/RowViewDialog";
import type { Txn } from "../api";
import { monthLabel, monthName } from "../month";
import { ruleName } from "../rules/ruleName";
import { countsInMonth } from "./countsIn";
import { setByWords, useOutcomeParts } from "./OutcomeTag";
import { rawText } from "./rawText";
import { useTransactionFacts } from "./transactionFacts";

type Props = {
  row: Txn;
  categories: Category[];
  /**
   * Every tracker, in Expenses: a tracker's category reads with its name in front and says
   * when it counts nowhere, as on the row. Left out on a tracker's own page.
   */
  trackers?: Tracker[];
  /** Every tracker, on any page: the one whose own account the entry is on is named. */
  allTrackers: Tracker[];
  /** What an uncategorised entry's category reads (a tracker's page); "To categorise" else. */
  noneLabel?: string;
  onClose: () => void;
  /** Gives the keys back to the row once the view has closed. */
  returnFocus?: () => void;
  /** An entry added by hand: its editor, shown in place behind the pencil. */
  renderEditor?: (back: () => void) => ReactNode;
};

/**
 * A transaction's view (row view dialog, spec §1.3): its description, where it comes from,
 * its signed amount, and the facts the row can only hint at. An entry added by hand gets a
 * pencil that edits it in place; one from the bank says why it has none.
 */
export function TransactionView({
  row: r,
  categories,
  trackers,
  allTrackers,
  noneLabel,
  onClose,
  returnFocus,
  renderEditor,
}: Props) {
  const { t } = useTranslation();
  const {
    words,
    pending,
    amount,
    against,
    green,
    date,
    facts,
    notCounted,
    ownTracker,
    transfer,
    note,
  } = useTransactionFacts(r, { categories, trackers, allTrackers });
  const outcome = useOutcomeParts(r, categories, trackers);

  // The outcome as the row names it; a pending entry waits for the bank, so it has none.
  const category =
    r.classification !== null
      ? outcome && (
          <span className="flex flex-col gap-1">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span
                aria-hidden="true"
                className="emoji inline-flex items-center"
              >
                {outcome.mark}
              </span>
              {/* A paired transfer is named once: its peer is the Transfer line's. */}
              <span>
                {r.transfer_peer
                  ? t("expenses.outcome.transfer")
                  : outcome.title}
              </span>
              {facts.notCounted && (
                <Badge>{t("expenses.outcome.notCounted")}</Badge>
              )}
            </span>
            {notCounted && (
              <span className="text-text-muted">{notCounted}</span>
            )}
          </span>
        )
      : pending
        ? null
        : (facts.uncategorisedIn?.name ??
          noneLabel ??
          t("expenses.views.triage"));

  // Who set the outcome, when it wasn't a person.
  const setBy =
    r.status === "booked" && r.triage_source === "rule"
      ? r.rule
        ? t("expenses.view.rule", { name: ruleName(r.rule) })
        : t("expenses.view.ruleNoName")
      : setByWords(r, t)?.description;

  // Only when it differs from the date's month (a dateless entry has none to differ from).
  const moved = r.date_known ? countsInMonth(r) : null;
  const countsIn =
    moved &&
    t(
      moved.byRule
        ? "expenses.view.countsInRule"
        : "expenses.view.countsInHand",
      {
        month: moved.crossYear
          ? monthLabel(moved.month, words)
          : monthName(moved.month, words),
      },
    );

  const subtitle = [
    r.source === "manual" && t("expenses.manual.byHand"),
    r.account_name,
    ownTracker?.name,
  ]
    .filter(Boolean)
    .join(" · ");

  const lead = (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>
        {/* The bank's sign stays; against the category's kind, a word says what it means. */}
        {against && (
          <span className="mr-2 text-sm font-normal text-text-muted">
            {t(`expenses.outcome.${against}`)}
          </span>
        )}
        <span className={green ? "text-success" : ""}>{amount}</span>
      </span>
      {pending && (
        <Badge tone="warning">{t("expenses.outcome.sortOnceBooked")}</Badge>
      )}
    </span>
  );

  const edit = renderEditor
    ? { renderEditor, editLabel: t("expenses.manual.edit") }
    : {};

  return (
    <RowViewDialog
      title={r.description}
      subtitle={subtitle}
      lead={lead}
      note={note}
      onClose={onClose}
      returnFocus={returnFocus}
      {...edit}
    >
      <DetailList
        items={[
          { label: t("expenses.view.date"), value: date },
          { label: t("expenses.view.category"), value: category },
          { label: t("expenses.view.setBy"), value: setBy },
          { label: t("expenses.view.countsIn"), value: countsIn },
          { label: t("expenses.view.transfer"), value: transfer },
          { label: t("expenses.view.bankText"), value: rawText(r) },
        ]}
      />
    </RowViewDialog>
  );
}
