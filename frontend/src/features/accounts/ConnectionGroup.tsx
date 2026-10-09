import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Trash2, Unplug } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD } from "@/shared/ui/Card";
import { formatDate } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { DisconnectDialog, type DisconnectKind } from "./DisconnectDialog";
import { focusAccountsHeading } from "./focus";
import { ProviderErrorAlert, isProviderRefusal } from "./ProviderErrorAlert";
import { consentState } from "./status";
import { AccountRows, type AccountRowHandlers } from "./AccountRow";
import type { SyncTracking } from "./useSyncTracking";
import {
  useAccountMutations,
  useConnectionMutations,
  type Account,
  type Connection,
} from "./useAccounts";

type Props = {
  connection: Connection;
  /** This connection's accounts, already filtered by `connection_id`. */
  accounts: Account[];
  onManage: (account: Account) => void;
  highlighted?: boolean;
  tracking: SyncTracking;
};

/**
 * One connection as one card: the bank, its consent state and `Sync all`/`Reconnect`/`Disconnect`
 * on the header, with its accounts in a divided list (a table to assistive tech) beneath. Consent expiry sits directly
 * above the accounts it will stop, and the bank name is said once instead of on every row.
 */
export function ConnectionGroup({
  connection,
  accounts,
  onManage,
  highlighted,
  tracking,
}: Props) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { update, syncNow } = useAccountMutations();
  const { reconnect } = useConnectionMutations();
  const [disconnecting, setDisconnecting] = useState(false);
  const blockedId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // mutateAsync, not mutate with an onSuccess: a mutation's per-call callbacks only fire for
  // its latest call, so "Sync all" used to track (and spin for) the last account only.
  function sync(a: Account) {
    syncNow
      .mutateAsync({ id: a.id, name: a.display_name })
      .then((run) => tracking.start(a.id, run.id, a.display_name))
      .catch(() => undefined); // the mutation's own onError already says what went wrong
  }

  const state = consentState(connection);
  // Expired or failed consent: every sync would fail, so syncing is switched off; the
  // disabled buttons point at the alert's sentence, which already says to reconnect.
  const syncBlocked = state.tone === "negative";

  const handlers: AccountRowHandlers = {
    onManage,
    onSyncNow: sync,
    syncBlockedBy: syncBlocked ? blockedId : undefined,
    onToggleTotals: (a, next) =>
      update.mutate({ id: a.id, patch: { include_in_totals: next } }),
    onRename: (a, name) =>
      update.mutate({ id: a.id, patch: { display_name: name } }),
    syncState: (a) => tracking.state(a.id),
  };

  const alerting = state.tone === "warning" || state.tone === "negative";
  const validDate = connection.valid_until
    ? formatDate(connection.valid_until, locale)
    : "";
  const bank = connection.aspsp_name;

  function doReconnect() {
    // A refusal from the last attempt is stale the moment the person tries again.
    reconnect.reset();
    reconnect.mutate(connection.id, {
      onSuccess: (result) => window.location.assign(result.url),
    });
  }

  function doSyncAll() {
    for (const a of accounts) sync(a);
  }

  // Keeping the accounts leaves the card in place, so focus goes to it; deleting them can
  // remove the card altogether, so focus goes to the section heading instead.
  function disconnected(kind: DisconnectKind) {
    setDisconnecting(false);
    // If keeping left no active account the card is gone too: fall back to the heading.
    if (kind === "keep") {
      setTimeout(() => {
        if (headingRef.current?.isConnected) headingRef.current.focus();
        else focusAccountsHeading();
      }, 0);
    } else focusAccountsHeading();
  }

  const revoked = connection.status === "revoked";

  const reconnectButton = (variant: "primary" | "secondary") => (
    <Button
      variant={variant}
      size="sm"
      loading={reconnect.isPending}
      onClick={doReconnect}
    >
      {t("accounts.connection.reconnect")}
    </Button>
  );

  // The badge is the at-a-glance state; for the two states that will stop the numbers, an
  // alert below the header says what breaks, in plain words, beside the one fix for it.
  let badge: ReactNode;
  let alert: ReactNode = null;
  // What the bank last reported for this connection, said once: inside the alert when there
  // is one, otherwise in a calm alert of its own.
  const lastError = connection.last_error ? (
    <p className="mt-1 break-words text-xs text-text">
      {t("accounts.connection.lastError")}{" "}
      <span className="font-mono">{connection.last_error}</span>
    </p>
  ) : null;
  switch (state.tone) {
    case "ok":
      badge = (
        <>
          <Badge tone="success">{t("accounts.connection.badge.active")}</Badge>
          {validDate && (
            <span className="text-xs text-text-muted">
              {t("accounts.connection.expires", { date: validDate })}
            </span>
          )}
        </>
      );
      break;
    case "warning":
      badge = (
        <Badge tone="warning">
          {t("accounts.connection.badge.expiresIn", {
            count: state.daysLeft ?? 0,
          })}
        </Badge>
      );
      alert = (
        <Alert tone="warning" role="alert" action={reconnectButton("primary")}>
          {t("accounts.connection.expiresSoon", {
            count: state.daysLeft ?? 0,
            bank,
          })}
          {lastError}
        </Alert>
      );
      break;
    case "negative": {
      const failed = connection.status === "failed";
      badge = (
        <Badge tone="danger">
          {failed
            ? t("accounts.connection.badge.failed")
            : t("accounts.connection.badge.expired")}
        </Badge>
      );
      // `daysLeft` is 0 only when the date itself has passed; a connection the bank marked
      // expired early has a date that would read as a future "ended on", so it gets none.
      const message = failed
        ? t("accounts.connection.failed", { bank })
        : state.daysLeft === 0 && validDate
          ? t("accounts.connection.expired", { bank, date: validDate })
          : t("accounts.connection.ended", { bank });
      alert = (
        <Alert tone="danger" role="alert" action={reconnectButton("primary")}>
          <span id={blockedId}>{message}</span>
          {lastError}
        </Alert>
      );
      break;
    }
    case "neutral":
      badge = <Badge>{t("accounts.connection.disconnected")}</Badge>;
      break;
  }

  if (!alert && lastError) {
    alert = (
      <Alert tone="warning" title={t("accounts.connection.lastErrorTitle")}>
        {lastError}
      </Alert>
    );
  }

  return (
    <div
      className={`${CARD} ${
        // A just-authorized connection is picked out with the selection colour, not motion.
        highlighted ? "ring-2 ring-primary" : ""
      }`}
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-start gap-3">
            {/* The connection carries no logo, so an initial stands in; it is decoration,
                the name beside it is the real text. */}
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-subtle text-sm font-semibold text-text"
            >
              {bank.trim().charAt(0).toUpperCase()}
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <h3
                ref={headingRef}
                tabIndex={-1}
                className="truncate text-base font-semibold text-text"
              >
                {bank}
              </h3>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {badge}
              </div>
              {revoked && (
                <p className="max-w-prose text-xs text-text-muted">
                  {t("accounts.connection.disconnectedHint")}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Nothing to sync on a disconnected connection: a disabled button with nothing
                to fix is noise. */}
            {!revoked && (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
                disabled={syncBlocked}
                aria-describedby={syncBlocked ? blockedId : undefined}
                onClick={doSyncAll}
              >
                {t("accounts.connection.syncAll")}
              </Button>
            )}
            {/* While an alert below holds the Reconnect, the header doesn't repeat it: one
                button for one fix. */}
            {!alerting && reconnectButton("secondary")}
            {revoked ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                aria-label={t("accounts.connection.deleteAccountsNamed", {
                  bank,
                })}
                onClick={() => setDisconnecting(true)}
              >
                {t("accounts.connection.deleteAccounts")}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                icon={<Unplug aria-hidden="true" className="h-4 w-4" />}
                aria-label={t("accounts.connection.disconnectNamed", { bank })}
                onClick={() => setDisconnecting(true)}
              >
                {t("accounts.connection.disconnect")}
              </Button>
            )}
          </div>
        </div>

        {/* Consent expiry is the only guaranteed future breakage here, and it breaks
            silently, so it is announced rather than merely coloured. */}
        {alert}

        {/* Below the header and any expiry alert, never above the Reconnect just clicked. */}
        {isProviderRefusal(reconnect.error) && (
          <ProviderErrorAlert error={reconnect.error} />
        )}
      </div>

      {/* A connection that shared no accounts gets one plain line rather than a bespoke
          block with its own button: the header (or the alert) already carries the one
          `Reconnect` this state needs, so a second copy here would just be a second button
          for the same action. */}
      {accounts.length === 0 ? (
        <p className="border-t border-border px-4 py-6 text-center text-sm text-text-muted sm:px-5">
          {t("accounts.empty.noAccountsShared", { bank })}
        </p>
      ) : (
        <AccountRows label={bank} accounts={accounts} handlers={handlers} />
      )}

      {disconnecting && (
        <DisconnectDialog
          connection={connection}
          accounts={accounts}
          mode={revoked ? "deleteOnly" : "disconnect"}
          onClose={() => setDisconnecting(false)}
          onDone={disconnected}
        />
      )}
    </div>
  );
}
