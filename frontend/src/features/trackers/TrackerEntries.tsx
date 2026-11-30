import { useId, useMemo, useState } from "react";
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
 * Its heading is for assistive tech only and takes focus when a filter is cleared.
 */
export function TrackerEntries({
  tracker,
  period,
  category,
  onCategoryChange,
  onShowYear,
}: {
  tracker: Tracker;
  period: TrackerPeriod;
  /** The category filter, kept in the URL. */
  category?: string;
  onCategoryChange: (category: string | undefined) => void;
  onShowYear: (year: number) => void;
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
      ownAccountIds: tracker.account_ids,
      onShowYear,
    }),
    [
      tracker.id,
      tracker.name,
      tracker.kind,
      tracker.account_ids,
      period,
      onShowYear,
    ],
  );
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1} className="sr-only">
        {t("trackers.entries.title")}
      </h2>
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
