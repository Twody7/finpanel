import { useMemo } from "react";
import type { Category } from "@/features/categories/useCategories";
import { useTrackers, type Tracker } from "@/features/trackers/api";
import type { Txn } from "../api";

/** Every tracker, archived too (they still label the rows already in them). */
export function useAllTrackers(): Tracker[] {
  const data = useTrackers(true).data;
  return useMemo(() => data ?? [], [data]);
}

/** The side of a tracker an entry in `category` counts on: switched on, or not. */
function sideOf(category: Category, tracker: Tracker): string | null {
  return category.kind === "income"
    ? tracker.income_counted_in
    : tracker.spending_counted_in;
}

export type TrackerFacts = {
  notCounted: boolean;
  countsUnder?: Category;
  uncategorisedIn?: Tracker;
};

/** The tracker whose category the row is in, if any (named where it counts nowhere). */
export function categoryTracker(
  row: Txn,
  categories: Category[],
  trackers: Tracker[],
): Tracker | undefined {
  const trackerId = categories.find(
    (c) => c.id === row.category_id,
  )?.tracker_id;
  return trackerId ? trackers.find((tr) => tr.id === trackerId) : undefined;
}

/** A row with nothing to say about trackers. */
export const NO_FACTS: TrackerFacts = { notCounted: false };

/**
 * What Expenses says about a row that belongs to a tracker. `notCounted`: its category is a
 * tracker's and that side has no household category to count under, so it is in no total.
 * `countsUnder`: the household category it counts under instead. `uncategorisedIn`: the
 * tracker whose own account it is on, while it has no category.
 */
export function trackerFacts(
  row: Txn,
  categories: Category[],
  trackers: Tracker[],
): TrackerFacts {
  const cat = row.category_id
    ? categories.find((c) => c.id === row.category_id)
    : undefined;
  if (cat?.tracker_id) {
    const tracker = trackers.find((tr) => tr.id === cat.tracker_id);
    if (!tracker) return NO_FACTS;
    const under = sideOf(cat, tracker);
    return {
      notCounted: under === null,
      countsUnder: under ? categories.find((c) => c.id === under) : undefined,
    };
  }
  if (!row.category_id && row.classification === null) {
    const own = trackers.find((tr) => tr.account_ids.includes(row.account_id));
    return { notCounted: false, uncategorisedIn: own };
  }
  return NO_FACTS;
}
