import { isYear } from "@/features/expenses/search";
import type { TrackerPeriod } from "./api";

export type TrackersSearch = {
  /** "all" or a counts-in year; missing: the period last used for the tracker, else All time. */
  period?: TrackerPeriod;
  /** The entries' category filter. */
  category?: string;
};

/** Typed search params. Invalid values drop out rather than throwing, so a hand-edited URL still loads. */
export function validateTrackersSearch(
  search: Record<string, unknown>,
): TrackersSearch {
  return {
    period:
      search.period === "all"
        ? "all"
        : isYear(search.period)
          ? Number(search.period)
          : undefined,
    category:
      typeof search.category === "string" && search.category
        ? search.category
        : undefined,
  };
}
