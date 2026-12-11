import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { KRAKEN_CARD_ID } from "@/features/kraken/kraken";
import { ProviderIcon } from "@/features/settings/ProviderIcon";
import { Alert } from "@/shared/ui/Alert";
import { buttonClass } from "@/shared/ui/Button";
import { CARD } from "@/shared/ui/Card";
import { AccountRows, type AccountRowHandlers } from "./AccountRow";
import { KRAKEN_HEADING_ID } from "./focus";
import { useSyncOne } from "./useSyncOne";
import type { SyncTracking } from "./useSyncTracking";
import type { Account } from "./useAccounts";

/**
 * Every Kraken account in one card, as a bank connection holds its accounts: their keys live
 * on Admin → Integrations (Manage keys), so this card only links there. A refused key is an
 * alert per account under the header, with its one fix (Replace key, on Integrations); the
 * rows beneath are the same rows as every other account's, deleted through their ⚙. A row
 * whose sync failed or was limited offers Sync for itself, as a bank's does (`canSyncAgain`);
 * otherwise the page's Sync all, or a new key, syncs them.
 */
export function KrakenGroup({
  accounts,
  onManage,
  tracking,
}: {
  accounts: Account[];
  onManage: (account: Account) => void;
  tracking: SyncTracking;
}) {
  const { t } = useTranslation();
  const title = t("settings.providers.kraken");
  const refused = accounts.filter((a) => a.connection_status === "failed");
  const syncOne = useSyncOne(tracking);
  const handlers: AccountRowHandlers = {
    onManage,
    syncState: (a) => tracking.state(a.id),
    onSync: syncOne.sync,
    syncStarting: syncOne.starting,
  };

  return (
    <div className={CARD}>
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-subtle"
            >
              <ProviderIcon provider="kraken" size={20} />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <h3
                id={KRAKEN_HEADING_ID}
                tabIndex={-1}
                className="text-base font-semibold text-text"
              >
                {title}
              </h3>
              <p className="text-xs text-text-muted">
                {t("accounts.kraken.group.readOnly")}
              </p>
            </div>
          </div>
          {/* Navigation, never the card's primary: the keys are kept on Integrations. */}
          <AppLink
            to="/admin/integrations"
            hash={KRAKEN_CARD_ID}
            aria-label={t("accounts.kraken.group.manageKeysLabel")}
            className={`${buttonClass("secondary", "sm")} ml-auto`}
          >
            <KeyRound aria-hidden="true" className="h-4 w-4" />
            {t("accounts.kraken.group.manageKeys")}
          </AppLink>
        </div>

        {refused.map((account) => (
          <Alert
            key={account.id}
            tone="danger"
            role="alert"
            action={
              // One fix, one primary, as a bank card's Reconnect: the long guidance is on
              // Integrations, where the key is replaced.
              <AppLink
                to="/admin/integrations"
                search={{ replaceKey: account.id }}
                aria-label={t("accounts.kraken.replaceKeyNamed", {
                  name: account.display_name,
                })}
                className={buttonClass("primary", "sm")}
              >
                {t("accounts.kraken.replaceKey")}
              </AppLink>
            }
          >
            {t("accounts.kraken.group.refused", {
              name: account.display_name,
            })}
          </Alert>
        ))}
      </div>

      <AccountRows label={title} accounts={accounts} handlers={handlers} />
    </div>
  );
}
