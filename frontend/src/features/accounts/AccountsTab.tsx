import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { KeyRound, Landmark, Plus } from "lucide-react";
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
import {
  ACCOUNTS_HEADING_ID,
  focusAccountsHeading,
  focusKrakenHeading,
} from "./focus";
import { isExchange, type JobRun, type KrakenConnected } from "./kraken";
import { accountsToOffer } from "./newAccounts";
import { NewAccountsPanel } from "./NewAccountsPanel";
import { ArchivedAccounts } from "./ArchivedAccounts";
import { ConnectDialog } from "./ConnectDialog";
import { ConnectKrakenDialog } from "./ConnectKrakenDialog";
import { ManageAccountDialog } from "./ManageAccountDialog";
import { ManualAccountDialog } from "./ManualAccountDialog";
import { ReturnPanel } from "./ReturnPanel";
import { useReturnFromBank } from "./useReturnFromBank";
import { useSyncTrackingContext } from "./syncTrackingContext";
import { SyncAllButton, useSyncAllBlockedReason } from "./SyncAllButton";
import { syncableAccounts } from "./syncSummary";
import {
  useAccounts,
  useConnections,
  useEnableBankingConfigured,
  type Account,
} from "./useAccounts";

/** The offered ids with these added at the end, each once. */
const withAdded = (prev: string[], ids: string[]) => [
  ...prev,
  ...ids.filter((id) => !prev.includes(id)),
];

/**
 * `?<param>=<id>` opens something for that account once the list has loaded, then leaves the
 * URL, as a bank return's params do: `?account=` (Admin → Monthly plan's "Change on Accounts")
 * its settings, `?replaceKey=` (a refused Kraken key's notice, Investments' header) the key
 * dialog. An id that isn't an active account (archived, deleted, mistyped) opens nothing and
 * says so.
 */
function useAccountLink(
  param: "account" | "replaceKey",
  accounts: Account[] | undefined,
  open: (account: Account) => void,
  fits: (account: Account) => boolean = () => true,
) {
  const { t } = useTranslation();
  const toast = useToast();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const handled = useRef<string | null>(null);
  const id = typeof search[param] === "string" ? search[param] : undefined;
  useEffect(() => {
    if (!id) {
      handled.current = null;
      return;
    }
    if (!accounts || handled.current === id) return;
    handled.current = id;
    const target = accounts.find(
      (a) => a.id === id && !a.archived_at && fits(a),
    );
    if (target) open(target);
    else toast.push({ kind: "info", message: t("accounts.deepLinkMissing") });
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({
        ...old,
        [param]: undefined,
      }),
      replace: true,
    });
    // `fits` is a filter written inline by the caller: its identity says nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, accounts, open, toast, t, navigate, param]);
}

export function AccountsTab() {
  const { t } = useTranslation();
  const [connectOpen, setConnectOpen] = useState(false);
  const [krakenOpen, setKrakenOpen] = useState(false);
  // The Kraken account whose key is being replaced (or connected again).
  const [rekeying, setRekeying] = useState<Account | null>(null);
  // The Kraken account just connected, picked out until the tab is left.
  const [krakenNew, setKrakenNew] = useState<string | null>(null);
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
  useAccountLink("account", accounts.data, openLinked);
  useAccountLink("replaceKey", accounts.data, setRekeying, isExchange);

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

  const krakenButton = (
    <Button
      variant="secondary"
      icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
      onClick={() => setKrakenOpen(true)}
    >
      {t("accounts.kraken.connect")}
    </Button>
  );

  // The first sync is queued, not done: the row says Syncing until it ends, and Sync all
  // follows it too. Its end goes unsaid when clean ("Kraken connected" was said).
  function follow(account: Pick<Account, "id" | "display_name">, run: JobRun) {
    tracking.start(
      [
        {
          accountId: account.id,
          runId: run.id,
          name: account.display_name,
          exchange: true,
        },
      ],
      [],
      { quiet: true },
    );
  }

  function connected(out: KrakenConnected) {
    setKrakenOpen(false);
    follow(out.account, out.sync_run);
    setKrakenNew(out.account.id);
    // Offered a role at once, like an account added by hand; the panel takes focus.
    setOffered((prev) => withAdded(prev, [out.account.id]));
    setOfferFocus((n) => n + 1);
  }

  function replaced(
    account: Pick<Account, "id" | "display_name">,
    run: JobRun,
  ) {
    setRekeying(null);
    setKrakenOpen(false);
    follow(account, run);
    // The button that opened it may be gone (the refused key's alert): the card's heading.
    focusKrakenHeading(account.id);
  }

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
              >
                {t("accounts.addManual")}
              </Button>
              {/* Kraken needs no Enable Banking: offered whether or not it is set up. */}
              {krakenButton}
              {configured && (
                <Button
                  icon={<Landmark aria-hidden="true" className="h-4 w-4" />}
                  onClick={() => setConnectOpen(true)}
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
              <Button variant="secondary" onClick={() => setManualOpen(true)}>
                {t("accounts.addManual")}
              </Button>
              {krakenButton}
              <AppLink
                to="/admin/integrations"
                className={buttonClass("primary")}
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
              <Button variant="secondary" onClick={() => setManualOpen(true)}>
                {t("accounts.addManual")}
              </Button>
              {krakenButton}
              <Button onClick={() => setConnectOpen(true)}>
                {t("accounts.connect")}
              </Button>
            </div>
          }
        />
      )}

      {!loading && hasAnything && (
        <AccountsList
          onManage={setManaging}
          onReplaceKey={setRekeying}
          highlightConnectionId={connectedId}
          highlightAccountId={krakenNew}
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
      {krakenOpen && (
        <ConnectKrakenDialog
          mode="connect"
          onClose={() => setKrakenOpen(false)}
          onConnected={connected}
          onReplaced={replaced}
        />
      )}
      {rekeying && (
        <ConnectKrakenDialog
          key={rekeying.id}
          mode="replace"
          account={rekeying}
          onClose={() => setRekeying(null)}
          onReplaced={replaced}
        />
      )}
      <ManualAccountDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        onCreated={(account) => {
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
