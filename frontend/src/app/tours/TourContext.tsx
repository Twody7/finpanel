import { createContext, useContext } from "react";
import type { TourId } from "./types";

/** What the tour engine offers the rest of the app (Task 4's `TourProvider` supplies it). */
export type TourApi = {
  /** The tour on screen, if any. */
  running: TourId | null;
  /** Starts a tour; `replay` skips the opening card and never marks it seen. */
  start: (id: TourId, opts?: { replay?: boolean }) => void;
  /** True while the welcome is on rail steps: Layout keeps the desktop rail expanded. */
  holdsRail: boolean;
  /** Layout's ref callback for the `data-tour-slot` div inside the open phone drawer. */
  drawerSlot: (el: HTMLElement | null) => void;
  /** Layout registers how to open and close the phone drawer. */
  registerDrawer: (open: () => void, close: () => void) => void;
};

const NONE: TourApi = {
  running: null,
  start: () => {},
  holdsRail: false,
  drawerSlot: () => {},
  registerDrawer: () => {},
};

export const TourContext = createContext<TourApi>(NONE);

export function useTour(): TourApi {
  return useContext(TourContext);
}
