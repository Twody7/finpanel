import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import type { Tracker } from "@/features/trackers/api";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { DetailList } from "@/shared/ui/DetailList";
import { RowViewDialog } from "@/shared/ui/RowViewDialog";
import type { Txn } from "../api";
import { monthLabel, monthName } from "../month";
import { ruleName } from "../rules/ruleName";
import { bookedMonth } from "./countsIn";
import { amountTone, setByWords, useOutcomeParts } from "./OutcomeTag";
import { rawText } from "./rawText";
import { NO_FACTS, trackerFacts } from "./trackerRows";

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
  const { t, i18n } = useTranslation();
  const householdLocale = useLocale();
  const words = displayLocale(i18n.language, householdLocale);
  const pending = r.status === "pending";
  const amount = formatMoney(r.amount, r.currency, householdLocale, {
    signDisplay: "exceptZero",
  });
  const shortDate = (iso: string) =>
    new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${iso}T00:00:00Z`));
  // A dateless entry's effective date is only the day it was added: never shown.
  const date = r.date_known
    ? new Intl.DateTimeFormat(words, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${r.effective_date}T00:00:00Z`))
    : t("trackers.entries.noDate");

  const outcome = useOutcomeParts(r, categories, trackers);
  const facts = trackers ? trackerFacts(r, categories, trackers) : NO_FACTS;
  const ownTracker = allTrackers.find((tr) =>
    tr.account_ids.includes(r.account_id),
  );
  const categoryTracker = trackers?.find(
    (tr) =>
      tr.id === categories.find((c) => c.id === r.category_id)?.tracker_id,
  );
  const tone = amountTone(r, categories);
  const green =
    tone.income && !pending && !r.counted_elsewhere && !facts.notCounted;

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
              <span>{outcome.title}</span>
              {facts.notCounted && (
                <Badge>{t("expenses.outcome.notCounted")}</Badge>
              )}
            </span>
            {facts.notCounted && (
              <span className="text-text-muted">
                {t("expenses.outcome.notCountedTitle", {
                  amount,
                  tracker: categoryTracker?.name,
                })}
              </span>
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
        : t("expenses.outcome.byRuleLabelNoPattern")
      : setByWords(r, t)?.description;

  // Only when it differs from the date's month (a dateless entry has none to differ from).
  const moved = r.date_known && r.counts_in_month !== bookedMonth(r);
  const crossYear =
    r.counts_in_month.slice(0, 4) !== r.effective_date.slice(0, 4);
  const countsIn =
    moved &&
    t(
      r.counts_in_source === "rule"
        ? "expenses.view.countsInRule"
        : "expenses.view.countsInHand",
      {
        month: crossYear
          ? monthLabel(r.counts_in_month, words)
          : monthName(r.counts_in_month, words),
      },
    );

  const peer = r.transfer_peer;
  const transfer =
    peer &&
    t("expenses.view.pairedWith", {
      account: peer.account_name,
      amount: formatMoney(peer.amount, peer.currency, householdLocale, {
        signDisplay: "exceptZero",
      }),
      date: shortDate(peer.effective_date),
    });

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
        {tone.against && (
          <span className="mr-2 text-sm font-normal text-text-muted">
            {t(`expenses.outcome.${tone.against}`)}
          </span>
        )}
        <span className={green ? "text-success" : ""}>{amount}</span>
      </span>
      {pending && (
        <Badge tone="warning">{t("expenses.outcome.sortOnceBooked")}</Badge>
      )}
    </span>
  );

  const note = pending
    ? t("expenses.outcome.pendingHelp")
    : r.source !== "manual"
      ? t("expenses.view.fromBank")
      : undefined;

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
