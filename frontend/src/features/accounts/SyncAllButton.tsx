import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import {
  bankCount,
  syncAllBlock,
  waitingAccounts,
  type SyncAllBlock,
} from "./syncSummary";
import type { Account } from "./useAccounts";
import { useSyncAll } from "./useSyncAll";

const BLOCK_KEYS: Record<
  Exclude<NonNullable<SyncAllBlock>["bank"], null>,
  string
> = {
  reconnect: "accounts.syncAll.blockedReconnect",
  rateLimited: "accounts.syncAll.blockedRateLimited",
  mixed: "accounts.syncAll.blockedMixed",
};

/** Why Sync all can't run now, in words, or null when it can. */
export function useSyncAllBlockedReason(accounts: Account[]): string | null {
  const { t } = useTranslation();
  const block = syncAllBlock(accounts);
  if (!block) return null;
  const waiting = waitingAccounts(accounts);
  // Only Kraken keys wait: say that alone, of one key or several.
  if (!block.bank)
    return t("accounts.syncAll.blockedReplaceKey", {
      count: waiting.replaceKey.length,
    });
  // Said of one bank or of several, as there are; the mixed case is worded for either.
  const count =
    block.bank === "reconnect"
      ? bankCount(waiting.reconnect)
      : block.bank === "rateLimited"
        ? bankCount(waiting.rateLimited)
        : undefined;
  const banks = t(BLOCK_KEYS[block.bank], count === undefined ? {} : { count });
  return block.replaceKey
    ? `${banks} ${t("accounts.syncAll.blockedAlsoReplaceKey")}`
    : banks;
}

/**
 * The page's one Sync all: every bank and Kraken account that can sync now, through one request that
 * queues a run per account. Busy (spinner, label unchanged) until the last of those runs has
 * finished; each row says its own state meanwhile, and one toast sums the batch up. Disabled,
 * pointing at the reason (`reasonId`), while nothing can sync.
 */
export function SyncAllButton({
  accounts,
  reasonId,
}: {
  /** The active accounts, as the list shows them. */
  accounts: Account[];
  /** The id of the text saying why nothing can sync; set only while that is so. */
  reasonId?: string;
}) {
  const { t } = useTranslation();
  const { run, busy } = useSyncAll(accounts);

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
