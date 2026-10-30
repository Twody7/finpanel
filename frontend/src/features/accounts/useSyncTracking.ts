import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";
import { investmentsKeys } from "@/features/investments/api";
import { summarise, type SkippedAccount, type SyncResult } from "./syncSummary";

type JobRun = components["schemas"]["JobRunOut"];

const POLL_MS = 2000;
/** The worker polls queued rows every 10s and a bank fetch takes tens of seconds; past this
 * the row says it is taking longer and points at Jobs, and the batch's toast says so. */
const TIMEOUT_MS = 90_000;
/** A run past that point is still followed, more slowly, so its row turns to the real result
 * (quietly: the batch's toast has been given) instead of saying "taking longer" for ever. */
const SLOW_POLL_MS = 10_000;
/** How long the "done" line keeps its count before decaying to the normal relative time. */
const DONE_DISPLAY_MS = 20_000;
/** How long after Sync all the accounts list polls quickly (see useAccounts). */
export const SYNC_BOOST_MS = 30_000;

type Outcome =
  | { kind: "pending" }
  | { kind: "done"; created: number; resolvedAt: number }
  // Not a clean sync: the bank refused (rate-limited, consent ended, an error) or the run
  // itself failed. The row then shows the account's own status (Failed with its Error
  // details, Rate-limited, Paused) once the accounts list is fetched again; the batch's toast
  // names it with the next step.
  | { kind: "failed"; status: string }
  | { kind: "crashed"; error: string; resolvedAt: number }
  // The run finished but the sync could not run at all (Enable Banking not set up): the
  // row says why, until the next sync is started.
  | { kind: "problem"; detail: string; resolvedAt: number }
  | { kind: "timeout" }
  // The account went away before its run (deleted, disconnected): nothing to say.
  | { kind: "quiet" };

type TrackedRun = {
  runId: string;
  name: string;
  /** A Kraken account's run: no transactions, and its end moves Investments' figures. */
  exchange: boolean;
  startedAt: number;
  outcome: Outcome;
};

/** One Sync all (or a Kraken key's first sync): the accounts it started, the ones it left
 * waiting, and whether a clean end goes unsaid (`quiet`: its dialog already said "connected"). */
type Batch = {
  accountIds: string[];
  skipped: SkippedAccount[];
  quiet: boolean;
};

export type SyncRowState =
  | { phase: "polling" }
  | { phase: "done"; created: number }
  // `resolvedAt`: when the run said so; a later successful sync makes it history.
  | { phase: "problem"; detail: string; resolvedAt: number }
  | { phase: "timeout" };

export type StartedRun = {
  accountId: string;
  runId: string;
  name: string;
  /** A Kraken account's run. */
  exchange?: boolean;
};

function result(record: TrackedRun): SyncResult {
  const { name, outcome, exchange } = record;
  switch (outcome.kind) {
    case "done":
      return { kind: "done", name, created: outcome.created, exchange };
    case "failed":
      return { kind: "failed", name, status: outcome.status, exchange };
    case "crashed":
      return { kind: "crashed", name, error: outcome.error };
    case "problem":
      return { kind: "problem", name, detail: outcome.detail };
    case "timeout":
      return { kind: "slow", name };
    default:
      return { kind: "quiet", name };
  }
}

/** What a finished run says about one account. */
function outcomeOf(run: JobRun, accountId: string, now: number): Outcome {
  if (run.status === "failed")
    return { kind: "crashed", error: run.error ?? "", resolvedAt: now };
  const metadata = run.metadata as Record<string, unknown>;
  if (metadata.status === "not_configured")
    return {
      kind: "problem",
      detail: typeof metadata.detail === "string" ? metadata.detail : "",
      resolvedAt: now,
    };
  const failures = Array.isArray(metadata.failures)
    ? (metadata.failures as { account_id?: string; status?: string }[])
    : [];
  const mine = failures.find((f) => f.account_id === accountId);
  if (mine) return { kind: "failed", status: mine.status ?? "error" };
  if (metadata.status !== "ok") return { kind: "failed", status: "error" };
  // A targeted run whose account was gone (deleted, disconnected) synced nothing.
  if (metadata.synced === 0) return { kind: "quiet" };
  const created = typeof metadata.created === "number" ? metadata.created : 0;
  return { kind: "done", created, resolvedAt: now };
}

/**
 * Tracks the runs behind a Sync all by polling `GET /jobs/runs/{run_id}` — not the
 * 60s-by-default accounts list — until each leaves queued/running, so a row can say
 * "Syncing" and then "✓ Synced just now · N new transactions" without waiting on the next
 * scheduled accounts refetch. Once every run of the batch has finished, one toast sums it up.
 *
 * One instance serves the whole app (`SyncTrackingProvider`, in the signed-in shell): the
 * Accounts tab's Sync all and rows, and Home's Sync, read the same map instead of each
 * polling their own copy of the same run, and a batch keeps being followed (its toast
 * included) after the page that started it is left.
 */
export function useSyncTracking() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const [records, setRecords] = useState<Record<string, TrackedRun>>({});
  const [batch, setBatch] = useState<Batch | null>(null);
  const [boostUntil, setBoostUntil] = useState(0);

  const active = Object.entries(records).filter(
    ([, r]) => r.outcome.kind === "pending" || r.outcome.kind === "timeout",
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
      refetchInterval: r.outcome.kind === "timeout" ? SLOW_POLL_MS : POLL_MS,
    })),
  });

  useEffect(() => {
    if (active.length === 0) return;
    // State updaters must be pure - StrictMode double-invokes them in development, and React
    // 18 may re-invoke one when a concurrent render is discarded - so the transitions are
    // computed here, in the effect body, and `setRecords` is called with the plain result.
    // The toast fires after that, outside anything React might call more than once.
    let changed = false;
    let finished = false;
    let exchangeFinished = false;
    const next = { ...records };
    const now = Date.now();
    active.forEach(([accountId, record], i) => {
      const run = results[i]?.data as JobRun | undefined;
      if (run?.status === "success" || run?.status === "failed") {
        next[accountId] = {
          ...record,
          outcome: outcomeOf(run, accountId, now),
        };
        changed = true;
        finished = true;
        if (record.exchange) exchangeFinished = true;
      } else if (
        record.outcome.kind === "pending" &&
        now - record.startedAt > TIMEOUT_MS
      ) {
        next[accountId] = { ...record, outcome: { kind: "timeout" } };
        changed = true;
      }
    });
    if (!changed) return;
    setRecords(next);
    // A finished run's row shows the account's own status (Failed, Rate-limited...) and new
    // balance, which only the accounts list carries: fetch it now rather than at the next
    // poll. Home follows that list for its own figures (`useFollowSyncs`). A run that only
    // turned slow changed nothing on the server.
    if (finished) void qc.invalidateQueries({ queryKey: ["accounts"] });
    // A Kraken sync moved coins: the investments figures (the page, Home's tile, the
    // accounts' "Holds" lines) are read again too.
    if (exchangeFinished)
      void qc.invalidateQueries({ queryKey: investmentsKeys.overviews });
    if (
      batch &&
      batch.accountIds.every((id) => next[id]?.outcome.kind !== "pending")
    ) {
      setBatch(null);
      const summary = summarise(
        batch.accountIds.map((id) => result(next[id]!)),
        batch.skipped,
        t,
        i18n.language,
      );
      if (!(batch.quiet && summary.kind === "success")) toast.push(summary);
    }
    // `results` (recreated by useQueries on every poll tick) is what should retrigger this;
    // `active`/`records`/`batch` are derived from state in the same render and would be
    // redundant here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, t, toast]);

  // Once a run resolves to "done" nothing polls it any more, so nothing would otherwise
  // trigger a re-render at the moment its 20s display window lapses. This schedules exactly
  // that: a no-op state update timed to land just after `resolvedAt + DONE_DISPLAY_MS`, so
  // `state()` below re-evaluates and the row falls back to its normal relative time. Only
  // for runs still inside their window: one already past it needs no timer, and re-arming
  // one at 0 ms would re-render without end.
  useEffect(() => {
    const now = Date.now();
    const timers = Object.values(records)
      .filter(
        (
          r,
        ): r is TrackedRun & {
          outcome: { kind: "done"; resolvedAt: number; created: number };
        } =>
          r.outcome.kind === "done" &&
          r.outcome.resolvedAt + DONE_DISPLAY_MS > now,
      )
      .map((r) =>
        setTimeout(
          () => setRecords((prev) => ({ ...prev })),
          r.outcome.resolvedAt + DONE_DISPLAY_MS - now + 1,
        ),
      );
    return () => timers.forEach(clearTimeout);
  }, [records]);

  /** Follows the runs a Sync all started; `skipped` are the accounts it left waiting. `quiet`
   * leaves a clean end unsaid (a Kraken key's first sync: its dialog said so already); a
   * problem is said all the same. Runs started while a batch is followed join it. */
  const start = useCallback(
    (
      runs: StartedRun[],
      skipped: SkippedAccount[],
      { quiet = false }: { quiet?: boolean } = {},
    ) => {
      if (runs.length === 0) {
        // Nothing to wait for: say at once what was left waiting, and why.
        toast.push(summarise([], skipped, t, i18n.language));
        return;
      }
      const startedAt = Date.now();
      setRecords((prev) => ({
        ...prev,
        ...Object.fromEntries(
          runs.map((r) => [
            r.accountId,
            {
              runId: r.runId,
              name: r.name,
              exchange: !!r.exchange,
              startedAt,
              outcome: { kind: "pending" } as Outcome,
            },
          ]),
        ),
      }));
      const ids = runs.map((r) => r.accountId);
      setBatch((prev) =>
        prev
          ? {
              accountIds: [
                ...prev.accountIds,
                ...ids.filter((id) => !prev.accountIds.includes(id)),
              ],
              skipped: [...prev.skipped, ...skipped],
              quiet: prev.quiet && quiet,
            }
          : { accountIds: ids, skipped, quiet },
      );
      setBoostUntil(startedAt + SYNC_BOOST_MS);
    },
    [toast, t, i18n.language],
  );

  const state = useCallback(
    (accountId: string): SyncRowState | undefined => {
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
          return {
            phase: "problem",
            detail: record.outcome.detail,
            resolvedAt: record.outcome.resolvedAt,
          };
        default:
          return undefined;
      }
    },
    [records],
  );

  /** When the account's last run itself failed (the job raised, or a restart cut it off),
   *  or null: its own sync status, from before, says nothing of it. */
  const failed = useCallback(
    (accountId: string): number | null => {
      const outcome = records[accountId]?.outcome;
      return outcome?.kind === "crashed" ? outcome.resolvedAt : null;
    },
    [records],
  );

  // Busy until the batch's last run has finished, not just while the request is in flight.
  // One object per change of what it says, so a poll tick re-renders no reader.
  const busy = batch !== null;
  return useMemo(
    () => ({ boostUntil, busy, start, state, failed }),
    [boostUntil, busy, start, state, failed],
  );
}

export type SyncTracking = ReturnType<typeof useSyncTracking>;
