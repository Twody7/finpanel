import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Table } from "@/shared/ui/Table";
import { ConnectionGroup } from "./ConnectionGroup";
import { ArchivedAccounts } from "./ArchivedAccounts";
import { useAccountColumns } from "./AccountRow";
import {
  useAccountMutations,
  useAccounts,
  useConnections,
  type Account,
} from "./useAccounts";

type Props = {
  onManage: (account: Account) => void;
  /** Wired for the connect/add-manual dialogs (Tasks 15 and 16); unused directly here. */
  onAddManual: () => void;
  onConnect: () => void;
  /** Set by the return-from-redirect panel (Task 17) once a connection was just authorized. */
  highlightConnectionId: string | null;
};

/**
 * The grouped accounts list: one header per bank connection with its accounts beneath, then
 * a trailing manual group, then the archived-accounts disclosure. Replaces three stacked
 * sections with one list, so a connection's consent state sits directly above the accounts it
 * will stop.
 */
export function AccountsList({ onManage, highlightConnectionId }: Props) {
  const accounts = useAccounts();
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
            />
          </div>
        );
      })}

      {manualAccounts.length > 0 && (
        <ManualGroup accounts={manualAccounts} onManage={onManage} />
      )}

      <ArchivedAccounts />
    </div>
  );
}

/** The trailing group for accounts with no bank connection: a title, no consent line, no actions. */
function ManualGroup({
  accounts,
  onManage,
}: {
  accounts: Account[];
  onManage: (account: Account) => void;
}) {
  const { t } = useTranslation();
  const { update, syncNow } = useAccountMutations();
  const columns = useAccountColumns({
    onManage,
    onSyncNow: (a) => syncNow.mutate(a.id),
    onToggleTotals: (a, next) =>
      update.mutate({ id: a.id, patch: { include_in_totals: next } }),
  });

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-surface-muted p-4">
      <h3 className="text-sm font-semibold">{t("accounts.manual.title")}</h3>
      <Table<Account> columns={columns} rows={accounts} rowKey={(a) => a.id} />
    </div>
  );
}
