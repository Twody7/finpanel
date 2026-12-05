import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import type { Tracker } from "@/features/trackers/api";
import { displayLocale, formatMoney } from "@/shared/format";
import type { Txn } from "../api";
import { amountGreen, amountTone } from "./OutcomeTag";
import { categoryTracker, NO_FACTS, trackerFacts } from "./trackerRows";

/**
 * What a transaction's view says about it, whichever shape the view takes (the desktop's
 * `TransactionView`, the phone's sheet): its signed amount and how it reads, its full date,
 * the tracker whose own account it is on, its transfer's other side, and the read-only note.
 */
export function useTransactionFacts(
  r: Txn,
  {
    categories,
    trackers,
    allTrackers,
  }: {
    categories: Category[];
    /** Every tracker, in Expenses; left out on a tracker's own page. */
    trackers?: Tracker[];
    /** Every tracker, on any page. */
    allTrackers: Tracker[];
  },
) {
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

  const facts = trackers ? trackerFacts(r, categories, trackers) : NO_FACTS;
  // In words, after a "Not counted" badge: where it counts instead.
  const notCounted = facts.notCounted
    ? t("expenses.outcome.notCountedTitle", {
        amount,
        tracker: trackers && categoryTracker(r, categories, trackers)?.name,
      })
    : undefined;

  const peer = r.transfer_peer;
  const transfer = peer
    ? t("expenses.view.pairedWith", {
        account: peer.account_name,
        amount: formatMoney(peer.amount, peer.currency, householdLocale, {
          signDisplay: "exceptZero",
        }),
        date: shortDate(peer.effective_date),
      })
    : undefined;

  // Why there is no pencil: a pending entry waits for the bank; a booked one is the bank's.
  const note = pending
    ? t("expenses.outcome.pendingHelp")
    : r.source !== "manual"
      ? t("expenses.view.fromBank")
      : undefined;

  return {
    words,
    pending,
    amount,
    /** "refund" / "reversal": the bank's sign against the category's kind. */
    against: amountTone(r, categories).against,
    green: amountGreen(r, categories, facts),
    date,
    shortDate,
    facts,
    notCounted,
    ownTracker: allTrackers.find((tr) => tr.account_ids.includes(r.account_id)),
    transfer,
    note,
  };
}
