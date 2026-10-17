import type { ReactNode } from "react";
import { SyncTrackingContext } from "./syncTrackingContext";
import { useSyncTracking } from "./useSyncTracking";

/**
 * Follows every Sync all for the whole signed-in app, above the pages: Home and Accounts show
 * the same runs, a click on one keeps the other's button busy, and the batch's toast still
 * comes after the page that started it is left.
 */
export function SyncTrackingProvider({ children }: { children: ReactNode }) {
  const tracking = useSyncTracking();
  return (
    <SyncTrackingContext.Provider value={tracking}>
      {children}
    </SyncTrackingContext.Provider>
  );
}
