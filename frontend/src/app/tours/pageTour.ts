import { useSyncExternalStore } from "react";
import { useRouterState } from "@tanstack/react-router";
import { firstStep, forDevice } from "./engine";
import { TOURS, subscribeTours, tourForPath, toursVersion } from "./registry";
import type { TourDefinition, TourId } from "./types";

/** Whether the tour has a step to show on this device, past its opening card. */
export function hasSteps(def: TourDefinition, phone: boolean): boolean {
  return forDevice(def.steps, phone).length > firstStep(def);
}

/**
 * The tour the account menu (and the phone drawer) replays on this page: the page's own, the
 * Dashboard tour on `/`, the Accounts tour on Admin → Accounts. Null where the path has no
 * tour, its tour isn't registered, or it has nothing to show on this device. Offered whether
 * tours are on or off: the person asked for it.
 */
export function usePageTour(phone: boolean): TourId | null {
  const raw = useRouterState({ select: (s) => s.location.pathname });
  // A page's tour registers when its module loads, possibly after this has rendered.
  useSyncExternalStore(subscribeTours, toursVersion);
  const pathname = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  const id = tourForPath(pathname, { replay: true });
  const def = id ? TOURS.get(id) : undefined;
  return def && hasSteps(def, phone) ? def.id : null;
}
