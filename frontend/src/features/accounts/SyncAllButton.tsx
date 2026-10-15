import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import {
  bankCount,
  syncAllBlock,
  waitingAccounts,
  type SyncAllBlock,
} from "./syncSummary";
import { useAccountMutations, type Account } from "./useAccounts";
import type { SyncTracking } from "./useSyncTracking";

const BLOCK_KEYS: Record<Exclude<SyncAllBlock, null>, string> = {
  reconnect: "accounts.syncAll.blockedReconnect",
  rateLimited: "accounts.syncAll.blockedRateLimited",
  mixed: "accounts.syncAll.blockedMixed",
};

/** Why Sync all can't run now, in words, or null when it can. */
export function useSyncAllBlockedReason(accounts: Account[]): string | null {
  const { t } = useTranslation();
  const block = syncAllBlock(accounts);
  if (!block) return null;
  // Said of one bank or of several, as there are; the mixed case is worded for either.
  const waiting = waitingAccounts(accounts);
  const count =
    block === "reconnect"
      ? bankCount(waiting.reconnect)
      : block === "rateLimited"
        ? bankCount(waiting.rateLimited)
        : undefined;
  return t(BLOCK_KEYS[block], count === undefined ? {} : { count });
}

/**
 * The page's one Sync all: every bank account that can sync now, through one request that
 * queues a run per account. Busy (spinner, label unchanged) until the last of those runs has
 * finished; each row says its own state meanwhile, and one toast sums the batch up. Disabled,
 * pointing at the reason (`reasonId`), while nothing can sync.
 */
export function SyncAllButton({
  accounts,
  tracking,
  reasonId,
}: {
  /** The active accounts, as the list shows them. */
  accounts: Account[];
  tracking: SyncTracking;
  /** The id of the text saying why nothing can sync; set only while that is so. */
  reasonId?: string;
}) {
  const { t } = useTranslation();
  const { syncAll } = useAccountMutations();
  const busy = syncAll.isPending || tracking.busy;

  function run() {
    const names = new Map(accounts.map((a) => [a.id, a.display_name]));
    const name = (id: string) => names.get(id) ?? id;
    syncAll
      .mutateAsync()
      .then((out) =>
        tracking.start(
          out.runs.map((r) => ({
            accountId: r.account_id,
            runId: r.run.id,
            name: name(r.account_id),
          })),
          out.skipped.map((s) => ({
            name: name(s.account_id),
            reason: s.reason,
          })),
        ),
      )
      .catch(() => undefined); // the mutation's own onError already says what went wrong
  }

  return (
    <Button
      variant="secondary"
      icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
      loading={busy}
      disabled={!!reasonId}
      aria-describedby={reasonId}
      onClick={run}
    >
      {t("accounts.syncAll.button")}
    </Button>
  );
}
