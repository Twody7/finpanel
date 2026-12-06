import type { ReactNode } from "react";
import type { Side } from "@/shared/ui/tour/placement";

export type TourId =
  | "welcome"
  | "dashboard"
  | "expenses"
  | "plan"
  | "investments"
  | "networth"
  | "utilities"
  | "children"
  | "trackers"
  | "admin"
  | "accounts";

export type ToursState = { seen: TourId[]; off: boolean };

/** One step of a tour (UX spec §1–3, plan Task 4). */
export type TourStep = {
  /** The step's id: its copy lives at `tours.<tour>.<id>.title|body|action`. */
  id: string;
  /** The `data-tour` value of the control it highlights, or null for a centred card. */
  target: string | null;
  /** The pathname the step belongs on; the engine navigates there first when needed. */
  route?: string;
  kind: "look" | "click" | "centred";
  /** A click step: the pathname its control leads to; the tour moves on once it has rendered. */
  to?: string;
  side?: Side;
  /** Expected to be missing in some page states (skipped silently; tests don't require it). */
  optional?: boolean;
  /** Shown only on phones (below 768px) or only from 768px up. */
  device?: "phone" | "desktop";
  /** Cut-out padding: 6 by default, 4 for rail and drawer entries. */
  pad?: 4 | 6;
  /** A link beside Done on this card (the welcome's Go to Accounts): it marks the tour seen,
   *  ends it, then navigates to `to`. Done turns secondary next to it. */
  extra?: { to: string; labelKey: string };
  /** The card's title is the highlighted target's visible text (trimmed `textContent`, else
   *  its `aria-label`), falling back to `tours.<tour>.<id>.title` when empty: the welcome's
   *  `children` step says "Child" or "Children" exactly as the menu does. */
  titleFromTarget?: boolean;
};

export type TourDefinition = {
  id: TourId;
  /** The opening card's tile icon. */
  icon: ReactNode;
  /** False only for the Dashboard tour, which runs as a replay alone. */
  opening: boolean;
  /** Which pathnames this tour belongs to. Definitions must not overlap: Admin's excludes
   *  `/admin/accounts`, which is the Accounts tour's; `/` is the welcome's (and the Dashboard's
   *  for a replay), resolved by `tourForPath`. */
  matches: (pathname: string) => boolean;
  steps: TourStep[];
  /** The welcome holds the desktop rail open while it runs. */
  holdsRail?: boolean;
};
