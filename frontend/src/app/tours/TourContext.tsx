import { createContext, useContext } from "react";
import type { TourId } from "./types";

/** What the tour engine offers the rest of the app (Task 4's `TourProvider` supplies it). */
export type TourApi = {
  /** The tour on screen, if any. */
  running: TourId | null;
  /** The page's own tour, held back on this visit (another tour ended here) while tours are
   *  on and it is unseen: what the header's Show me around replays. */
  held: TourId | null;
  /**
   * Starts a tour. `replay` skips the opening card and the steps already missing from the
   * loaded page; every run that ends marks its tour seen. `returnTo: "menu"`: started from the
   * phone drawer, so when the control that started it is gone the focus goes to Menu.
   */
  start: (id: TourId, opts?: { replay?: boolean; returnTo?: "menu" }) => void;
  /** True while the welcome is on rail steps: Layout keeps the desktop rail expanded. */
  holdsRail: boolean;
  /** Layout's ref callback for the `data-tour-slot` div inside the open phone drawer. */
  drawerSlot: (el: HTMLElement | null) => void;
  /** Layout registers how to open and close the phone drawer. */
  registerDrawer: (open: () => void, close: () => void) => void;
};

const NONE: TourApi = {
  running: null,
  held: null,
  start: () => {},
  holdsRail: false,
  drawerSlot: () => {},
  registerDrawer: () => {},
};

export const TourContext = createContext<TourApi>(NONE);

export function useTour(): TourApi {
  return useContext(TourContext);
}
