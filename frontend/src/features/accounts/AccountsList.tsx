import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Wallet } from "lucide-react";
import { CARD } from "@/shared/ui/Card";
import { ConnectionGroup } from "./ConnectionGroup";
import { KrakenGroup } from "./KrakenGroup";
import { isExchange } from "./kraken";
import { AccountRows, type AccountRowHandlers } from "./AccountRow";
import { visibleConnections } from "./status";
import { useSyncTracking, type SyncTracking } from "./useSyncTracking";
import { useAccounts, useConnections, type Account } from "./useAccounts";

type Props = {
  onManage: (account: Account) => void;
  /** Set by the return-from-redirect panel once a connection was just authorized. */
  highlightConnectionId: string | null;
  /** A Kraken account just connected: its card is picked out and scrolled to. */
  highlightAccountId?: string | null;
  /** Opens the Kraken key dialog for that account (Replace key, Connect again). */
  onReplaceKey?: (account: Account) => void;
  /** The host's tracking, shared with its Sync all button; without one the list tracks its
   *  own. */
  tracking?: SyncTracking;
};

/**
 * The grouped accounts list: one card per bank connection with its accounts beneath, then one
 * card per Kraken account (each holds its own key), then a trailing manual card. Replaces two
 * stacked sections with one list, so a connection's consent state sits directly above the
 * accounts it will stop.
 *
 * The archived-accounts disclosure is rendered by `AccountsTab`, not here: it must stay
 * reachable even when this list never mounts (no active account, no connection), so it
 * cannot live inside a component that itself requires one of those to exist.
 */
export function AccountsList({
  onManage,
  highlightConnectionId,
  highlightAccountId = null,
  onReplaceKey = () => {},
  tracking: hosted,
}: Props) {
  // Shared by every group below (bank connections and the manual group) so a sync tracked
  // here shows up wherever that account's row happens to live, and its boost speeds up this
  // same list's own poll rather than one only some of the groups see.
  const ownTracking = useSyncTracking();
  const tracking = hosted ?? ownTracking;
  const accounts = useAccounts(tracking.boostUntil);
  const connections = useConnections();
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const highlightKrakenRef = useRef<HTMLDivElement | null>(null);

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

  const krakenShown = !!accounts.data?.some((a) => a.id === highlightAccountId);
  useEffect(() => {
    if (highlightAccountId && krakenShown)
      highlightKrakenRef.current?.scrollIntoView?.({
        behavior: "smooth",
        block: "center",
      });
  }, [highlightAccountId, krakenShown]);

  const allAccounts = accounts.data ?? [];
  const allConnections = connections.data ?? [];
  const manualAccounts = allAccounts.filter((a) => a.kind === "manual");
  const krakenAccounts = allAccounts.filter(isExchange);

  return (
    <div className="flex flex-col gap-4">
      {visibleConnections(allConnections, allAccounts).map((connection) => {
        const own = allAccounts.filter(
          (a) => a.connection_id === connection.id,
        );
        const isHighlighted = connection.id === highlightConnectionId;
        return (
          <div
            key={connection.id}
            ref={isHighlighted ? highlightRef : undefined}
          >
            <ConnectionGroup
              connection={connection}
              accounts={own}
              onManage={onManage}
              highlighted={isHighlighted}
              tracking={tracking}
            />
          </div>
        );
      })}

      {krakenAccounts.map((account) => {
        const isHighlighted = account.id === highlightAccountId;
        return (
          <div
            key={account.id}
            ref={isHighlighted ? highlightKrakenRef : undefined}
          >
            <KrakenGroup
              account={account}
              onManage={onManage}
              onReplaceKey={onReplaceKey}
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

/** The trailing card for accounts with no bank connection: a title, no consent line, no actions. */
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
  const handlers: AccountRowHandlers = {
    onManage,
    syncState: (a) => tracking.state(a.id),
  };

  return (
    <div className={CARD}>
      <div className="flex items-start gap-3 p-4 sm:p-5">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-subtle text-text"
        >
          <Wallet className="h-4 w-4" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-base font-semibold text-text">
            {t("accounts.manual.title")}
          </h3>
          <p className="text-xs text-text-muted">
            {t("accounts.manual.description")}
          </p>
        </div>
      </div>
      <AccountRows
        label={t("accounts.manual.title")}
        accounts={accounts}
        handlers={handlers}
      />
    </div>
  );
}
