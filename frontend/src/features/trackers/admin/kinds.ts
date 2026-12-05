import type { Tracker, TrackerFollowBy, TrackerKind } from "../api";

export type Side = "income" | "spending";
export type CategoryKind = "income" | "expense";

/** The tracker's kind, typed (the API sends a plain string). */
export const kindOf = (tr: Pick<Tracker, "kind">): TrackerKind =>
  tr.kind === "in" || tr.kind === "out" ? tr.kind : "both";

/** How the tracker is followed, typed (the API sends a plain string). */
export const followOf = (tr: Pick<Tracker, "follow_by">): TrackerFollowBy =>
  tr.follow_by === "total" ? "total" : "time";

/** The sides a kind has: money in is income, money out is spending. */
export const sidesOf = (kind: TrackerKind): Side[] =>
  kind === "in"
    ? ["income"]
    : kind === "out"
      ? ["spending"]
      : ["income", "spending"];

/** The category kinds a tracker of this kind may hold. */
export const categoryKindsOf = (kind: TrackerKind): CategoryKind[] =>
  kind === "in"
    ? ["income"]
    : kind === "out"
      ? ["expense"]
      : ["expense", "income"];

export const sideOfCategory = (kind: string): Side =>
  kind === "income" ? "income" : "spending";

export const categoryKindOfSide = (side: Side): CategoryKind =>
  side === "income" ? "income" : "expense";

/** The tracker field naming the household category a side counts under. */
export const countedField = (side: Side) =>
  side === "income"
    ? ("income_counted_in" as const)
    : ("spending_counted_in" as const);
