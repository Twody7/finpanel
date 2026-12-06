import type { ReactNode } from "react";
import type { components } from "@/shared/api/schema";
import type { Side } from "@/shared/ui/tour/placement";

/** The tour ids, from the generated schema: the backend's `TourId` Literal is the one list. */
export type TourId = components["schemas"]["ToursOut"]["seen"][number];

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
  /**
   * An extra primary action on this step's card (the welcome's last card: Go to Accounts). The
   * engine renders it as an `AppLink` styled `buttonClass("primary", "sm")` beside Done (which
   * turns secondary); pressing it marks the tour seen, ends it, then navigates to `to`.
   * `labelKey` is an i18n key.
   */
  extra?: { to: string; labelKey: string };
  /**
   * The card's title is the highlighted control's visible text (the menu's own label, which
   * reads "Child" with exactly one child); falls back to the step's title key when empty.
   */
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
