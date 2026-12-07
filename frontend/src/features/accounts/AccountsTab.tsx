import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Landmark, Plus } from "lucide-react";
import { Button, buttonClass } from "@/shared/ui/Button";
import { SectionHeader } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { AppLink } from "@/app/AppLink";
import { useAccountRoles, usePlanSettings } from "@/features/plan/api";
import { AccountsList } from "./AccountsList";
import { visibleConnections } from "./status";
import { ACCOUNTS_HEADING_ID, focusAccountsHeading } from "./focus";
import { accountsToOffer } from "./newAccounts";
import { NewAccountsPanel } from "./NewAccountsPanel";
import { ArchivedAccounts } from "./ArchivedAccounts";
import { ConnectDialog } from "./ConnectDialog";
import { ManageAccountDialog } from "./ManageAccountDialog";
import { ManualAccountDialog } from "./ManualAccountDialog";
import { ReturnPanel } from "./ReturnPanel";
import { useReturnFromBank } from "./useReturnFromBank";
import "./tour";
import { useSyncTrackingContext } from "./syncTrackingContext";
import { SyncAllButton, useSyncAllBlockedReason } from "./SyncAllButton";
import { syncableAccounts } from "./syncSummary";
import {
  useAccounts,
  useConnections,
  useEnableBankingConfigured,
  isWallet,
  type Account,
} from "./useAccounts";

/** The offered ids with these added at the end, each once. */
const withAdded = (prev: string[], ids: string[]) => [
  ...prev,
  ...ids.filter((id) => !prev.includes(id)),
];

/**
 * `?account=<id>` (Admin → Monthly plan's "Change on Accounts", a new Kraken account's "Open in
 * Accounts") opens that account's settings once the list has loaded, then leaves the URL, as a
 * bank return's params do. An id that isn't an active account (archived, deleted, mistyped)
 * opens nothing and says so.
 */
function useAccountLink(
  accounts: Account[] | undefined,
  open: (account: Account) => void,
) {
  const { t } = useTranslation();
  const toast = useToast();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const handled = useRef<string | null>(null);
  const id = typeof search.account === "string" ? search.account : undefined;
  useEffect(() => {
    if (!id) {
      handled.current = null;
      return;
    }
    if (!accounts || handled.current === id) return;
    handled.current = id;
    const target = accounts.find((a) => a.id === id && !a.archived_at);
    if (target) open(target);
    else toast.push({ kind: "info", message: t("accounts.deepLinkMissing") });
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({
        ...old,
        account: undefined,
      }),
      replace: true,
    });
  }, [id, accounts, open, toast, t, navigate]);
}

export function AccountsTab() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const [connectOpen, setConnectOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [managing, setManaging] = useState<Account | null>(null);
  // Opened from a link: there is no opener on this tab to give focus back to.
  const [linkedOpen, setLinkedOpen] = useState(false);
  // The app's one tracker (the shell owns it), shared by the Sync all button, the list and
  // Home, so the button stays busy while the rows say what each sync is doing.
  const tracking = useSyncTrackingContext();
  const blockedReasonId = useId();
  const { configured, isPending: configPending } = useEnableBankingConfigured();
  const { connectedId, errorCode, boostUntil } = useReturnFromBank();
  const accounts = useAccounts(Math.max(boostUntil, tracking.boostUntil));
  const connections = useConnections();
  const openLinked = useCallback((account: Account) => {
    setManaging(account);
    setLinkedOpen(true);
  }, []);
  useAccountLink(accounts.data, openLinked);

  // Accounts just added (by hand, or by the bank connection we just came back from) are
  // offered a role at once. Cleared by Done, and by leaving the tab; nothing is persisted.
  const roles = useAccountRoles();
  const planSettings = usePlanSettings();
  const [offered, setOffered] = useState<string[]>([]);
  const [offerFocus, setOfferFocus] = useState(0);
  const offeredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!connectedId || offeredFor.current === connectedId) return;
    // Unreadable plan settings: offer them all, and the panel says why it can't show roles.
    if (!accounts.data || !(planSettings.data || planSettings.isError)) return;
    // A snapshot, once per return: a row whose role is then saved stays where it is.
    offeredFor.current = connectedId;
    const ids = accountsToOffer(accounts.data, connectedId, roles);
    setOffered((prev) => withAdded(prev, ids));
  }, [
    connectedId,
    accounts.data,
    planSettings.data,
    planSettings.isError,
    roles,
  ]);

  const loading = configPending || accounts.isPending || connections.isPending;
  const hasAnything =
    (accounts.data?.length ?? 0) > 0 ||
    visibleConnections(connections.data ?? [], accounts.data ?? []).length > 0;
  const connectedConnection = connections.data?.find(
    (c) => c.id === connectedId,
  );
  // Sync all is about bank and Kraken accounts: none (only manual ones, or disconnected ones),
  // no button. While none of them can sync now, the button stays, disabled, with the reason.
  const canEverSync = syncableAccounts(accounts.data ?? []).length > 0;
  const blockedReason = useSyncAllBlockedReason(accounts.data ?? []);

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title={t("accounts.title")}
        titleId={ACCOUNTS_HEADING_ID}
        headingTabIndex={-1}
        description={
          <>
            {t("accounts.description")}
            {!loading && canEverSync && blockedReason && (
              <span id={blockedReasonId} className="mt-1 block text-xs">
                {blockedReason}
              </span>
            )}
          </>
        }
        actions={
          !loading &&
          hasAnything && (
            <>
              {canEverSync && (
                <SyncAllButton
                  accounts={accounts.data ?? []}
                  reasonId={blockedReason ? blockedReasonId : undefined}
                />
              )}
              <Button
                variant="secondary"
                icon={<Plus aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setManualOpen(true)}
                data-tour="accounts.manual"
              >
                {t("accounts.addManual")}
              </Button>
              {configured && (
                <Button
                  icon={<Landmark aria-hidden="true" className="h-4 w-4" />}
                  onClick={() => setConnectOpen(true)}
                  data-tour="accounts.connect"
                >
                  {t("accounts.connect")}
                </Button>
              )}
            </>
          )
        }
      />

      {(connectedId || errorCode) && (
        <ReturnPanel
          connectedId={connectedId}
          errorCode={errorCode}
          bankName={connectedConnection?.aspsp_name ?? null}
          accountCount={connectedConnection?.account_count ?? 0}
          onRetry={() => setConnectOpen(true)}
        />
      )}

      {offered.length > 0 && (
        <NewAccountsPanel
          accountIds={offered}
          focusRequest={offerFocus}
          onDone={() => {
            setOffered([]);
            // The button just pressed is gone.
            focusAccountsHeading();
          }}
        />
      )}

      {loading && (
        // Only after a beat, so a fast answer doesn't flash a placeholder.
        <Delayed>
          <div aria-hidden="true" className="flex flex-col gap-4">
            <Skeleton className="h-36 rounded-lg" />
            <Skeleton className="h-24 rounded-lg" />
          </div>
        </Delayed>
      )}

      {!loading && !hasAnything && !configured && (
        // The prerequisite lives in a different tab, and nothing else says so. Routing
        // there beats a button that fails on click.
        <EmptyState
          icon={<Landmark />}
          title={t("accounts.empty.notConfigured.title")}
          body={t("accounts.empty.notConfigured.body")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="secondary"
                onClick={() => setManualOpen(true)}
                data-tour="accounts.manual"
              >
                {t("accounts.addManual")}
              </Button>
              <AppLink
                to="/admin/integrations"
                className={buttonClass("primary")}
                data-tour="accounts.setup"
              >
                {t("accounts.empty.notConfigured.action")}
              </AppLink>
            </div>
          }
        />
      )}

      {!loading && !hasAnything && configured && (
        <EmptyState
          icon={<Landmark />}
          title={t("accounts.empty.none.title")}
          body={t("accounts.empty.none.body")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="secondary"
                onClick={() => setManualOpen(true)}
                data-tour="accounts.manual"
              >
                {t("accounts.addManual")}
              </Button>
              <Button
                onClick={() => setConnectOpen(true)}
                data-tour="accounts.connect"
              >
                {t("accounts.connect")}
              </Button>
            </div>
          }
        />
      )}

      {!loading && hasAnything && (
        <AccountsList
          onManage={setManaging}
          highlightConnectionId={connectedId}
          tracking={tracking}
        />
      )}

      {/* Rendered unconditionally (outside the `hasAnything` gate, and after both the list
          and the empty states) so the restore path stays reachable even when every account
          is archived and there is no connection: archiving must never be a one-way door.
          `ArchivedAccounts` itself renders null once nothing is archived, so this adds
          nothing to the common case. */}
      {!loading && <ArchivedAccounts />}

      <ConnectDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
      <ManualAccountDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        onCreated={(account) => {
          // A crypto wallet takes no role: no offer, but where its coins are recorded.
          if (isWallet(account)) {
            toast.push({
              kind: "success",
              message: t("accounts.manual.walletAdded", {
                name: account.display_name,
              }),
              action: {
                label: t("accounts.manual.walletAddedAction"),
                onClick: () => void navigate({ to: "/investments" }),
              },
            });
            return;
          }
          setOffered((prev) => withAdded(prev, [account.id]));
          setOfferFocus((n) => n + 1);
        }}
      />
      {managing && (
        <ManageAccountDialog
          key={managing.id}
          account={managing}
          onClose={() => {
            setManaging(null);
            if (linkedOpen) {
              setLinkedOpen(false);
              focusAccountsHeading();
            }
          }}
        />
      )}
    </div>
  );
}
