import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { useSession, type SessionInfo } from "@/features/auth/useSession";
import type { TourId, ToursState } from "./types";

/**
 * The tour routes are typed by hand until the generated client carries them
 * (`make gen-client`); the shapes are the backend's `ToursOut` and `{ off }`.
 */
type PutResult = Promise<{ data?: ToursState }>;
type ToursClient = {
  PUT(
    path: "/auth/tours/{tour_id}",
    init: { params: { path: { tour_id: TourId } } },
  ): PutResult;
  PUT(path: "/auth/tours", init: { body: { off: boolean } }): PutResult;
};
const tours = api as unknown as ToursClient;

const NONE: ToursState = { seen: [], off: false };

/** Writes that failed (or are still in flight): kept in memory, retried on the next call. */
const pendingSeen = new Set<TourId>();
const inFlight = new Set<TourId>();
let pendingOff: boolean | null = null;
let offInFlight = false;

/** For tests: forget what a previous test left unsaved. */
export function resetPendingTours() {
  pendingSeen.clear();
  inFlight.clear();
  pendingOff = null;
  offInFlight = false;
}

const withTours = (
  s: SessionInfo | null | undefined,
  change: (t: ToursState) => ToursState,
): SessionInfo | null | undefined =>
  s ? { ...s, user: { ...s.user, tours: change(s.user.tours ?? NONE) } } : s;

/** Sends what is pending. Never throws: a failure leaves it pending for the next call. */
function flush() {
  for (const id of [...pendingSeen]) {
    if (inFlight.has(id)) continue;
    inFlight.add(id);
    void tours
      .PUT("/auth/tours/{tour_id}", { params: { path: { tour_id: id } } })
      .then(() => pendingSeen.delete(id))
      .catch(() => undefined)
      .finally(() => inFlight.delete(id));
  }
  if (pendingOff !== null && !offInFlight) {
    const off = pendingOff;
    offInFlight = true;
    void tours
      .PUT("/auth/tours", { body: { off } })
      .then(() => {
        if (pendingOff === off) pendingOff = null;
      })
      .catch(() => undefined)
      .finally(() => {
        offInFlight = false;
      });
  }
}

const update = (qc: QueryClient, change: (t: ToursState) => ToursState) =>
  qc.setQueryData<SessionInfo | null>(["session"], (s) => withTours(s, change));

/** The session's tours, merged with what was marked seen or turned off but not yet saved. */
export function useToursState(): ToursState {
  const tours = useSession().data?.user.tours ?? NONE;
  const seen = [...tours.seen];
  for (const id of pendingSeen) if (!seen.includes(id)) seen.push(id);
  return { seen, off: pendingOff ?? tours.off };
}

export function useMarkTourSeen(): (id: TourId) => void {
  const qc = useQueryClient();
  return useCallback(
    (id) => {
      pendingSeen.add(id);
      update(qc, (t) =>
        t.seen.includes(id) ? t : { ...t, seen: [...t.seen, id] },
      );
      flush();
    },
    [qc],
  );
}

export function useSetToursOff(): (off: boolean) => void {
  const qc = useQueryClient();
  return useCallback(
    (off) => {
      pendingOff = off;
      update(qc, (t) => ({ ...t, off }));
      flush();
    },
    [qc],
  );
}
