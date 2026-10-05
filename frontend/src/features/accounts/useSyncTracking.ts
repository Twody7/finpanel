import { useEffect, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";

type JobRun = components["schemas"]["JobRunOut"];

const POLL_MS = 2000;
/** The worker polls queued rows every 10s and a bank fetch takes tens of seconds; past this
 * the row stops waiting and points at Jobs instead. */
const TIMEOUT_MS = 90_000;
/** How long the "done" line keeps its count before decaying to the normal relative time. */
const DONE_DISPLAY_MS = 20_000;
/** How long after a "Sync now" click the accounts list polls quickly (see useAccounts). */
export const SYNC_BOOST_MS = 30_000;

type Outcome =
  | { kind: "pending" }
  | { kind: "done"; created: number; resolvedAt: number }
  // Rate-limited, another failure status, or a run-level crash: none of these is a clean
  // sync, so nothing here claims one. A rate-limited or failed account already gets its own
  // badge from the account row's normal status logic once the (boosted) accounts poll catches
  // up; a run-level crash gets a one-off toast instead, fired the moment this is set.
  | { kind: "quiet" }
  // The run finished but the sync could not run at all (Enable Banking not set up): the
  // row says why, until the next sync is started.
  | { kind: "problem"; detail: string }
  | { kind: "timeout" };

type TrackedRun = {
  runId: string;
  name: string;
  startedAt: number;
  outcome: Outcome;
};

export type SyncRowState =
  | { phase: "polling" }
  | { phase: "done"; created: number }
  | { phase: "problem"; detail: string }
  | { phase: "timeout" };

/**
 * Tracks the run behind each "Sync now" click by polling `GET /jobs/runs/{run_id}` — not the
 * 60s-by-default accounts list — until it leaves queued/running, so a row can say "Syncing…"
 * and then "✓ Synced just now · N new transactions" without waiting on the next scheduled
 * accounts refetch.
 *
 * One instance is shared by every group in the accounts tab (`AccountsList` owns it and
 * passes it down) so a bank-connection group and the manual group read the same map instead
 * of each polling their own copy of the same run.
 */
export function useSyncTracking() {
  const { t } = useTranslation();
  const toast = useToast();
  const [records, setRecords] = useState<Record<string, TrackedRun>>({});
  const [boostUntil, setBoostUntil] = useState(0);

  const active = Object.entries(records).filter(
    ([, r]) => r.outcome.kind === "pending",
  );

  const results = useQueries({
    queries: active.map(([, r]) => ({
      queryKey: ["job-run", r.runId],
      queryFn: async () =>
        unwrap(
          await api.GET("/jobs/runs/{run_id}", {
            params: { path: { run_id: r.runId } },
          }),
        ),
      refetchInterval: POLL_MS,
    })),
  });

  useEffect(() => {
    if (active.length === 0) return;
    // State updaters must be pure - StrictMode double-invokes them in development, and React
    // 18 may re-invoke one when a concurrent render is discarded - so the transitions are
    // computed here, in the effect body, and `setRecords` is called with the plain result.
    // Toasts fire after that, outside anything React might call more than once.
    let changed = false;
    const next = { ...records };
    const failedToasts: { name: string; error: string | null }[] = [];
    const now = Date.now();
    active.forEach(([accountId, record], i) => {
      const run = results[i]?.data as JobRun | undefined;
      if (run?.status === "success") {
        const metadata = run.metadata as Record<string, unknown>;
        const failures = Array.isArray(metadata.failures)
          ? (metadata.failures as { account_id?: string }[])
          : [];
        const mine = failures.some((f) => f.account_id === accountId);
        const createdRaw = metadata.created;
        const created = typeof createdRaw === "number" ? createdRaw : 0;
        next[accountId] = {
          ...record,
          outcome:
            !mine && metadata.status === "ok"
              ? { kind: "done", created, resolvedAt: now }
              : metadata.status === "not_configured"
                ? {
                    kind: "problem",
                    detail:
                      typeof metadata.detail === "string"
                        ? metadata.detail
                        : "",
                  }
                : { kind: "quiet" },
        };
        changed = true;
      } else if (run?.status === "failed") {
        failedToasts.push({ name: record.name, error: run.error });
        next[accountId] = { ...record, outcome: { kind: "quiet" } };
        changed = true;
      } else if (now - record.startedAt > TIMEOUT_MS) {
        next[accountId] = { ...record, outcome: { kind: "timeout" } };
        changed = true;
      }
    });
    if (changed) setRecords(next);
    failedToasts.forEach(({ name, error }) =>
      toast.push({
        kind: "error",
        message: t("accounts.sync.failedToast", { name, error: error ?? "" }),
      }),
    );
    // `results` (recreated by useQueries on every poll tick) is what should retrigger this;
    // `active`/`records` are derived from state in the same render and would be redundant here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, t, toast]);

  // Once a run resolves to "done" nothing polls it any more, so nothing would otherwise
  // trigger a re-render at the moment its 20s display window lapses. This schedules exactly
  // that: a no-op state update timed to land right after `resolvedAt + DONE_DISPLAY_MS`, so
  // `state()` below re-evaluates and the row falls back to its normal relative time.
  useEffect(() => {
    const timers = Object.values(records)
      .filter(
        (
          r,
        ): r is TrackedRun & {
          outcome: { kind: "done"; resolvedAt: number; created: number };
        } => r.outcome.kind === "done",
      )
      .map((r) =>
        setTimeout(
          () => setRecords((prev) => ({ ...prev })),
          Math.max(r.outcome.resolvedAt + DONE_DISPLAY_MS - Date.now(), 0),
        ),
      );
    return () => timers.forEach(clearTimeout);
  }, [records]);

  function start(accountId: string, runId: string, name: string) {
    setRecords((prev) => ({
      ...prev,
      [accountId]: {
        runId,
        name,
        startedAt: Date.now(),
        outcome: { kind: "pending" },
      },
    }));
    setBoostUntil(Date.now() + SYNC_BOOST_MS);
  }

  function state(accountId: string): SyncRowState | undefined {
    const record = records[accountId];
    if (!record) return undefined;
    switch (record.outcome.kind) {
      case "pending":
        return { phase: "polling" };
      case "timeout":
        return { phase: "timeout" };
      case "done":
        return Date.now() - record.outcome.resolvedAt < DONE_DISPLAY_MS
          ? { phase: "done", created: record.outcome.created }
          : undefined;
      case "problem":
        return { phase: "problem", detail: record.outcome.detail };
      case "quiet":
        return undefined;
    }
  }

  return { boostUntil, start, state };
}

export type SyncTracking = ReturnType<typeof useSyncTracking>;
