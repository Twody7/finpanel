import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Table } from "@/shared/ui/Table";
import { ConnectionGroup } from "./ConnectionGroup";
import { useAccountColumns } from "./AccountRow";
import { useSyncTracking, type SyncTracking } from "./useSyncTracking";
import {
  useAccountMutations,
  useAccounts,
  useConnections,
  type Account,
} from "./useAccounts";

type Props = {
  onManage: (account: Account) => void;
  /** Set by the return-from-redirect panel once a connection was just authorized. */
  highlightConnectionId: string | null;
};

/**
 * The grouped accounts list: one header per bank connection with its accounts beneath, then
 * a trailing manual group. Replaces two stacked sections with one list, so a connection's
 * consent state sits directly above the accounts it will stop.
 *
 * The archived-accounts disclosure is rendered by `AccountsTab`, not here: it must stay
 * reachable even when this list never mounts (no active account, no connection), so it
 * cannot live inside a component that itself requires one of those to exist.
 */
export function AccountsList({ onManage, highlightConnectionId }: Props) {
  // Shared by every group below (bank connections and the manual group) so a "Sync now"
  // click tracked here shows up wherever that account's row happens to live, and its boost
  // speeds up this same list's own poll rather than one only some of the groups see.
  const tracking = useSyncTracking();
  const accounts = useAccounts(tracking.boostUntil);
  const connections = useConnections();
  const highlightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (highlightConnectionId) {
      highlightRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
    // Only re-run when the target itself changes, or once the connections it might match
    // have loaded; re-scrolling on every poll would fight anyone reading the page.
  }, [highlightConnectionId, connections.data]);

  const allAccounts = accounts.data ?? [];
  const allConnections = connections.data ?? [];
  const manualAccounts = allAccounts.filter((a) => a.kind === "manual");

  return (
    <div className="flex flex-col gap-4">
      {allConnections.map((connection) => {
        const isHighlighted = connection.id === highlightConnectionId;
        return (
          <div
            key={connection.id}
            ref={isHighlighted ? highlightRef : undefined}
          >
            <ConnectionGroup
              connection={connection}
              accounts={allAccounts.filter(
                (a) => a.connection_id === connection.id,
              )}
              onManage={onManage}
              highlighted={isHighlighted}
              tracking={tracking}
            />
          </div>
        );
      })}

      {manualAccounts.length > 0 && (
        <ManualGroup
          accounts={manualAccounts}
          onManage={onManage}
          tracking={tracking}
        />
      )}
    </div>
  );
}

/** The trailing group for accounts with no bank connection: a title, no consent line, no actions. */
function ManualGroup({
  accounts,
  onManage,
  tracking,
}: {
  accounts: Account[];
  onManage: (account: Account) => void;
  tracking: SyncTracking;
}) {
  const { t } = useTranslation();
  const { update, syncNow } = useAccountMutations();
  const columns = useAccountColumns({
    onManage,
    onSyncNow: (a) =>
      syncNow.mutate(
        { id: a.id, name: a.display_name },
        { onSuccess: (run) => tracking.start(a.id, run.id, a.display_name) },
      ),
    onToggleTotals: (a, next) =>
      update.mutate({ id: a.id, patch: { include_in_totals: next } }),
    onRename: (a, name) =>
      update.mutate({ id: a.id, patch: { display_name: name } }),
    syncState: (a) => tracking.state(a.id),
  });

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-surface-muted p-4">
      <h3 className="text-sm font-semibold">{t("accounts.manual.title")}</h3>
      <Table<Account> columns={columns} rows={accounts} rowKey={(a) => a.id} />
    </div>
  );
}
