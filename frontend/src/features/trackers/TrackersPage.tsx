import { useEffect } from "react";
import { useParams } from "@tanstack/react-router";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { useTrackers, writeLastTracker } from "./api";

/** A tracker's page. The figures and entries come with the page's own task; for now it
 *  names the tracker, so the menu's links resolve. */
export function TrackersPage() {
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const trackers = useTrackers();
  const active = (trackers.data ?? [])
    .filter((tr) => !tr.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order);
  const tracker = active.find((tr) => tr.id === tab) ?? active[0];
  useEffect(() => {
    if (tracker) writeLastTracker(tracker.id);
  }, [tracker]);
  return (
    <div className={PAGE}>
      <PageHeader title={tracker?.name ?? ""} />
    </div>
  );
}
