import type { Category } from "@/features/categories/useCategories";
import type { Tracker } from "./api";

/**
 * The tracker categories a picker or a select offers, grouped: each active tracker in its
 * own order with its active categories in theirs. An archived tracker's categories are never
 * offered (they still label the rows already in them), and a tracker with none has no group.
 */
export function trackerGroups(
  categories: Category[],
  trackers: Tracker[],
): { tracker: Tracker; categories: Category[] }[] {
  return trackers
    .filter((tr) => !tr.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((tracker) => ({
      tracker,
      categories: categories
        .filter((c) => c.tracker_id === tracker.id && !c.archived_at)
        .sort((a, b) => a.sort_order - b.sort_order),
    }))
    .filter((g) => g.categories.length > 0);
}

/**
 * Options for a `Select`: the household's categories as they are, then each active tracker's
 * as an `<optgroup>` named for it. Without `trackers` every category stays in the plain list
 * (a tracker's own page, where all of them are one tracker's).
 */
export function groupedOptions<O>(
  categories: Category[],
  trackers: Tracker[] | undefined,
  option: (c: Category) => O,
): { options: O[]; groups: { label: string; options: O[] }[] } {
  if (!trackers) return { options: categories.map(option), groups: [] };
  return {
    options: categories.filter((c) => !c.tracker_id).map(option),
    groups: trackerGroups(categories, trackers).map((g) => ({
      label: g.tracker.name,
      options: g.categories.map(option),
    })),
  };
}
