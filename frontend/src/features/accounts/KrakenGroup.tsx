import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Trash2, Unplug } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD } from "@/shared/ui/Card";
import { AccountRows, type AccountRowHandlers } from "./AccountRow";
import {
  focusAccountsHeading,
  focusKrakenHeading,
  krakenHeadingId,
} from "./focus";
import {
  KrakenDisconnectDialog,
  type KrakenDisconnectKind,
} from "./KrakenDisconnectDialog";
import type { SyncTracking } from "./useSyncTracking";
import type { Account } from "./useAccounts";

/**
 * One Kraken account as one card, as a bank connection is one: each holds its own key. The
 * header says the key's state (`connection_status`: active, failed when Kraken refused it,
 * revoked once disconnected) with its one fix beside it; the account's row beneath is the
 * same row as every other account's. No per-row sync: the page's Sync all, or Replace key,
 * syncs it.
 */
export function KrakenGroup({
  account,
  onManage,
  onReplaceKey,
  highlighted,
  tracking,
}: {
  account: Account;
  onManage: (account: Account) => void;
  /** Opens the key dialog in replace mode (also "Connect again" on a disconnected one). */
  onReplaceKey: (account: Account) => void;
  highlighted?: boolean;
  tracking: SyncTracking;
}) {
  const { t } = useTranslation();
  const [disconnecting, setDisconnecting] = useState(false);
  const name = account.display_name;
  const status = account.connection_status;
  const revoked = status === "revoked";
  const refused = status === "failed";

  const handlers: AccountRowHandlers = {
    onManage,
    syncState: (a) => tracking.state(a.id),
  };

  const replaceButton = (variant: "primary" | "secondary", again = false) => (
    <Button
      variant={variant}
      size="sm"
      icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
      aria-label={t(
        again
          ? "accounts.kraken.connectAgainNamed"
          : "accounts.kraken.replaceKeyNamed",
        { name },
      )}
      onClick={() => onReplaceKey(account)}
    >
      {t(again ? "accounts.kraken.connectAgain" : "accounts.kraken.replaceKey")}
    </Button>
  );

  let badge: ReactNode;
  if (revoked) badge = <Badge>{t("accounts.connection.disconnected")}</Badge>;
  else if (refused)
    badge = <Badge tone="danger">{t("accounts.kraken.badge.refused")}</Badge>;
  else
    badge = (
      <>
        <Badge tone="success">{t("accounts.connection.badge.active")}</Badge>
        <span className="text-xs text-text-muted">
          {t("accounts.kraken.readOnlyKey")}
        </span>
      </>
    );

  // Keeping the account leaves the card, so focus goes to its heading; deleting it removes
  // the card, so focus goes to the section's.
  function done(kind: KrakenDisconnectKind) {
    setDisconnecting(false);
    if (kind === "keep") focusKrakenHeading(account.id);
    else focusAccountsHeading();
  }

  return (
    <div className={`${CARD} ${highlighted ? "ring-2 ring-primary" : ""}`}>
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-start gap-3">
            {/* An initial, as for a bank: no third party's mark in the interface. */}
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-subtle text-sm font-semibold text-text"
            >
              K
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <h3
                id={krakenHeadingId(account.id)}
                tabIndex={-1}
                className="truncate text-base font-semibold text-text"
              >
                {t("accounts.kraken.title")}
              </h3>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {badge}
              </div>
              {revoked && (
                <p className="max-w-prose text-xs text-text-muted">
                  {t("accounts.kraken.disconnectedHint")}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* While the refused key's alert holds Replace key, the header doesn't repeat it:
                one button for one fix. */}
            {revoked
              ? replaceButton("secondary", true)
              : !refused && replaceButton("secondary")}
            {revoked ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                aria-label={t("accounts.kraken.deleteAccountNamed", { name })}
                onClick={() => setDisconnecting(true)}
              >
                {t("accounts.kraken.deleteAccount")}
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                icon={<Unplug aria-hidden="true" className="h-4 w-4" />}
                aria-label={t("accounts.kraken.disconnectNamed", { name })}
                onClick={() => setDisconnecting(true)}
              >
                {t("accounts.connection.disconnect")}
              </Button>
            )}
          </div>
        </div>

        {refused && (
          <Alert tone="danger" role="alert" action={replaceButton("primary")}>
            {account.last_sync_error || t("accounts.kraken.refusedFallback")}
          </Alert>
        )}
      </div>

      <AccountRows label={name} accounts={[account]} handlers={handlers} />

      {disconnecting && (
        <KrakenDisconnectDialog
          account={account}
          mode={revoked ? "deleteOnly" : "disconnect"}
          onClose={() => setDisconnecting(false)}
          onDone={done}
        />
      )}
    </div>
  );
}
