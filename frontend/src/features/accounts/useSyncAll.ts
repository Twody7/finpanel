import { useSyncTrackingContext } from "./syncTrackingContext";
import { useAccountMutations, type Account } from "./useAccounts";

/**
 * Sync all, wherever its button sits (Accounts, Home): one request that queues a run per bank
 * and Kraken account that can sync now, then the app's tracker follows those runs (a Kraken
 * run's end refreshes Investments too). Busy from the click
 * until the last run has finished, whichever page started it.
 */
export function useSyncAll(accounts: Account[]) {
  const tracking = useSyncTrackingContext();
  const { syncAll } = useAccountMutations();
  const busy = syncAll.isPending || tracking.busy;

  function run() {
    // A batch is already being followed: the server would hand back the same runs.
    if (busy) return;
    const names = new Map(accounts.map((a) => [a.id, a.display_name]));
    const name = (id: string) => names.get(id) ?? id;
    const exchange = new Set(
      accounts.filter((a) => a.kind === "exchange").map((a) => a.id),
    );
    syncAll
      .mutateAsync()
      .then((out) =>
        tracking.start(
          out.runs.map((r) => ({
            accountId: r.account_id,
            runId: r.run.id,
            name: name(r.account_id),
            exchange: exchange.has(r.account_id),
          })),
          out.skipped.map((s) => ({
            name: name(s.account_id),
            reason: s.reason,
          })),
        ),
      )
      .catch(() => undefined); // the mutation's own onError already says what went wrong
  }

  return { run, busy };
}
