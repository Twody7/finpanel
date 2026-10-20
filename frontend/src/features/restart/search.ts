import type { NavigateFn } from "@/app/navigate";

/**
 * Where a restore lands, in the restarting page's URL, so a reload keeps the place:
 * - `restarting`: finpanel restarts itself on the restored data;
 * - `finishing`: the restore needed a restart to finish (the 500 `restart_needed`);
 * - `required`: restored, but the key comes from FINPANEL_MASTER_KEY(_FILE) (`source`) and the
 *   person must set it and restart;
 * - `check`: the answer was lost after the upload, or a restore was already running: the page
 *   finds out how it ended, counting from `since` (ms since the epoch).
 * `boot` is the api process before the restore (`GET /ready`'s `boot_id`): a different one
 * means finpanel is back. `via` says where the restore came from, for the way back. `from:
 * "running"` marks a `check` entered by waiting on a restore that was already running: past
 * the deadline, only a restart can still be pending.
 */
export type RestartingSearch = {
  state: "restarting" | "finishing" | "required" | "check";
  boot: string;
  via: "admin" | "setup";
  source?: "env" | "file";
  since?: number;
  from?: "running";
};

const STATES = new Set(["restarting", "finishing", "required", "check"]);

/** The route's validateSearch: unknown values are dropped, never trusted. */
export function validateRestartingSearch(
  search: Record<string, unknown>,
): RestartingSearch {
  const out: RestartingSearch = {
    state:
      typeof search.state === "string" && STATES.has(search.state)
        ? (search.state as RestartingSearch["state"])
        : "check",
    boot: typeof search.boot === "string" ? search.boot : "",
    via: search.via === "setup" ? "setup" : "admin",
  };
  if (search.source === "env" || search.source === "file")
    out.source = search.source;
  if (search.from === "running") out.from = "running";
  const since = Number(search.since);
  if (search.since !== undefined && Number.isFinite(since) && since > 0)
    out.since = since;
  return out;
}

/** After a restore: the page that waits for finpanel, replacing this one in the history. */
export function goRestarting(navigate: NavigateFn, landing: RestartingSearch) {
  navigate({ to: "/restarting", search: landing, replace: true });
}
