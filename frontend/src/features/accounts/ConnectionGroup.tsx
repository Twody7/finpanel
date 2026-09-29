import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Table } from "@/shared/ui/Table";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { formatDate } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { consentState } from "./status";
import { useAccountColumns } from "./AccountRow";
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
 * One connection as a group header — the bank, its consent state and `Reconnect`/`Sync
 * all`/`Remove` — with its accounts in a table beneath. Consent expiry sits directly above
 * the accounts it will stop, and the bank name is said once instead of on every row.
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
  const { reconnect, remove } = useConnectionMutations();
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  function sync(a: Account) {
    syncNow.mutate(
      { id: a.id, name: a.display_name },
      { onSuccess: (run) => tracking.start(a.id, run.id, a.display_name) },
    );
  }

  const columns = useAccountColumns({
    onManage,
    onSyncNow: sync,
    onToggleTotals: (a, next) =>
      update.mutate({ id: a.id, patch: { include_in_totals: next } }),
    onRename: (a, name) =>
      update.mutate({ id: a.id, patch: { display_name: name } }),
    syncState: (a) => tracking.state(a.id),
  });

  const state = consentState(connection);
  const alerting = state.tone === "warning" || state.tone === "negative";
  const validDate = connection.valid_until
    ? formatDate(connection.valid_until, locale)
    : "";

  function doReconnect() {
    reconnect.mutate(connection.id, {
      onSuccess: (result) => window.location.assign(result.url),
    });
  }

  function doSyncAll() {
    for (const a of accounts) sync(a);
  }

  function doRemove() {
    remove.mutate(connection.id, {
      onSuccess: () => setConfirmingRemove(false),
    });
  }

  let consentLine: ReactNode;
  switch (state.tone) {
    case "ok":
      consentLine = (
        <span className="text-text-muted">
          {t("accounts.connection.expires", { date: validDate })}
        </span>
      );
      break;
    case "warning":
      consentLine = (
        <Badge tone="warning">
          {t("accounts.connection.expiresSoon", {
            days: state.daysLeft,
            bank: connection.aspsp_name,
          })}
        </Badge>
      );
      break;
    case "negative":
      consentLine = (
        <Badge tone="negative">
          {t("accounts.connection.expired", {
            bank: connection.aspsp_name,
            date: validDate,
          })}
        </Badge>
      );
      break;
    case "neutral":
      consentLine = (
        <Badge tone="neutral">{t("accounts.connection.disconnected")}</Badge>
      );
      break;
  }

  return (
    <div
      className={`flex flex-col gap-3 rounded-lg bg-surface-muted p-4 ${
        highlighted ? "ring-2 ring-accent/60" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{connection.aspsp_name}</h3>
          {/* Consent expiry is the only guaranteed future breakage here, and it breaks
              silently, so it is announced rather than merely coloured. */}
          {alerting ? <div role="alert">{consentLine}</div> : consentLine}
        </div>
        <div className="flex gap-2">
          <Button
            variant={alerting ? "primary" : "secondary"}
            loading={reconnect.isPending}
            onClick={doReconnect}
          >
            {t("accounts.connection.reconnect")}
          </Button>
          <Button variant="ghost" onClick={doSyncAll}>
            {t("accounts.connection.syncAll")}
          </Button>
          <Button variant="ghost" onClick={() => setConfirmingRemove(true)}>
            {t("accounts.connection.remove")}
          </Button>
        </div>
      </div>

      {/* A connection that shared no accounts gets `Table`'s own `empty` slot rather than a
          bespoke block beside it: the header above already carries the one `Reconnect` this
          state needs, so a second copy of the button here would just be a second button for
          the same action. */}
      <Table<Account>
        columns={columns}
        rows={accounts}
        rowKey={(a) => a.id}
        empty={t("accounts.empty.noAccountsShared", {
          bank: connection.aspsp_name,
        })}
      />

      <ConfirmDialog
        open={confirmingRemove}
        title={t("accounts.connection.removeTitle", {
          bank: connection.aspsp_name,
        })}
        body={t("accounts.connection.removeWarning")}
        confirmLabel={t("accounts.connection.remove")}
        loading={remove.isPending}
        onConfirm={doRemove}
        onCancel={() => setConfirmingRemove(false)}
      />
    </div>
  );
}
