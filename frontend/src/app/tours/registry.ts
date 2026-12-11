import type { TourDefinition, TourId } from "./types";

/** Every tour, registered by its feature's `tour.ts` (imported by the feature's page module). */
export const TOURS = new Map<TourId, TourDefinition>();

/** Bumped by every registration: a lazy page module registers its tour after the page's
 *  route has rendered, and the engine's auto start must look again then. */
let version = 0;
const listeners = new Set<() => void>();

export function registerTour(def: TourDefinition): void {
  TOURS.set(def.id, def);
  version += 1;
  listeners.forEach((l) => l());
}

/** For `useSyncExternalStore`: the registry's version and its change feed. */
export const toursVersion = () => version;
export function subscribeTours(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The tour that belongs to a pathname. `/` is the welcome on its own, and the Dashboard tour when
 * replayed from the account menu. Otherwise the one registered tour whose `matches` accepts it.
 */
export function tourForPath(
  pathname: string,
  opts: { replay?: boolean } = {},
): TourId | null {
  if (pathname === "/") return opts.replay ? "dashboard" : "welcome";
  for (const def of TOURS.values()) {
    if (def.id !== "welcome" && def.id !== "dashboard" && def.matches(pathname))
      return def.id;
  }
  return null;
}
