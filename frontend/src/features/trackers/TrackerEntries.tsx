import { useId, useMemo, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { currentMonth } from "@/features/expenses/month";
import {
  TriageTable,
  type TrackerScope,
} from "@/features/expenses/transactions/TriageTable";
import type { Tracker, TrackerPeriod } from "./api";

const NO_ACCOUNTS: { id: string; display_name: string }[] = [];

/**
 * The tracker page's entries (UX §2.6, owner choice 5): Expenses' table in its tracker mode,
 * every entry of the period newest first, uncategorised ones in date order among the rest.
 * Its heading is for assistive tech only and takes focus when a filter is cleared. A polite
 * status says which entries a breakdown line just chose (UX §2.4).
 */
export function TrackerEntries({
  tracker,
  period,
  category,
  onCategoryChange,
  onShowYear,
  status,
  sectionRef,
}: {
  tracker: Tracker;
  period: TrackerPeriod;
  /** The category filter, kept in the URL. */
  category?: string;
  onCategoryChange: (category: string | undefined) => void;
  onShowYear: (year: number) => void;
  /** Read out politely: the entries a breakdown line just chose. */
  status?: string;
  sectionRef?: Ref<HTMLElement>;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const [oldestFirst, setOldestFirst] = useState(false);
  const scope: TrackerScope = useMemo(
    () => ({
      id: tracker.id,
      name: tracker.name,
      period,
      kind: tracker.kind,
      followBy: tracker.follow_by,
      ownAccountIds: tracker.account_ids,
      onShowYear,
    }),
    [
      tracker.id,
      tracker.name,
      tracker.kind,
      tracker.follow_by,
      tracker.account_ids,
      period,
      onShowYear,
    ],
  );
  return (
    <section ref={sectionRef} aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1} className="sr-only">
        {t("trackers.entries.title")}
      </h2>
      <p role="status" className="sr-only">
        {status}
      </p>
      <TriageTable
        // The dialogs that need a month (Count in month, rules) start from this one.
        month={currentMonth()}
        view="all"
        oldestFirst={oldestFirst}
        onOrderChange={setOldestFirst}
        onViewChange={() => {}}
        category={category}
        onCategoryChange={onCategoryChange}
        accounts={NO_ACCOUNTS}
        tracker={scope}
      />
    </section>
  );
}
