import type { TourDefinition, TourId } from "./types";

/** Every tour, registered by its feature's `tour.ts` (imported by the feature's page module). */
export const TOURS = new Map<TourId, TourDefinition>();

export function registerTour(def: TourDefinition): void {
  TOURS.set(def.id, def);
}

/**
 * The tour that belongs to a pathname. `/` is the welcome on its own, and the Dashboard tour when
 * replayed with Show me around. Otherwise the one registered tour whose `matches` accepts it.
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
