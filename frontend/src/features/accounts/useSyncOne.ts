import { useState } from "react";
import { useAccountMutations, type Account } from "./useAccounts";
import type { SyncTracking } from "./useSyncTracking";

/**
 * The Sync on a row whose sync failed (a bank's or Kraken's): one request that queues that account's run (or hands
 * back the one already on its way), then the tracker follows it like a Sync all's, so the row
 * shows Syncing until the run has ended, not just until the request returns.
 */
export function useSyncOne(tracking: SyncTracking) {
  const { syncOne } = useAccountMutations();
  const [starting, setStarting] = useState<string | null>(null);

  function sync(account: Account) {
    if (starting || tracking.state(account.id)?.phase === "polling") return;
    setStarting(account.id);
    syncOne
      .mutateAsync(account.id)
      .then((out) =>
        tracking.start(
          [
            {
              accountId: out.account_id,
              runId: out.run.id,
              name: account.display_name,
              // A Kraken account's run: its end moves Investments' figures too.
              exchange: account.kind === "exchange",
            },
          ],
          [],
        ),
      )
      .catch(() => undefined) // the mutation's own onError already says what went wrong
      .finally(() => setStarting(null));
  }

  return { sync, starting: (account: Account) => starting === account.id };
}
