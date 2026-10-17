import { createContext, useContext } from "react";
import type { SyncTracking } from "./useSyncTracking";

export const SyncTrackingContext = createContext<SyncTracking | null>(null);

/** The app's one sync tracker (see `SyncTrackingProvider`). */
export function useSyncTrackingContext(): SyncTracking {
  const tracking = useContext(SyncTrackingContext);
  if (!tracking)
    throw new Error("useSyncTrackingContext needs a SyncTrackingProvider");
  return tracking;
}
