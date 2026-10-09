import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Landmark, Plus } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { SectionHeader } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useNavigateFn } from "@/app/navigate";
import { AccountsList } from "./AccountsList";
import { visibleConnections } from "./status";
import { ACCOUNTS_HEADING_ID } from "./focus";
import { ArchivedAccounts } from "./ArchivedAccounts";
import { ConnectDialog } from "./ConnectDialog";
import { ManageAccountDialog } from "./ManageAccountDialog";
import { ManualAccountDialog } from "./ManualAccountDialog";
import { ReturnPanel } from "./ReturnPanel";
import { useReturnFromBank } from "./useReturnFromBank";
import { useSyncTracking } from "./useSyncTracking";
import {
  useAccounts,
  useConnections,
  useEnableBankingConfigured,
  type Account,
} from "./useAccounts";

export function AccountsTab() {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const [connectOpen, setConnectOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [managing, setManaging] = useState<Account | null>(null);
  // Owned here, above both the list and the Manage dialog, so a sync started from either
  // shows on the account's row in the same way.
  const tracking = useSyncTracking();
  const { configured, isPending: configPending } = useEnableBankingConfigured();
  const { connectedId, errorCode, boostUntil } = useReturnFromBank();
  const accounts = useAccounts(boostUntil);
  const connections = useConnections();

  const loading = configPending || accounts.isPending || connections.isPending;
  const hasAnything =
    (accounts.data?.length ?? 0) > 0 ||
    visibleConnections(connections.data ?? [], accounts.data ?? []).length > 0;
  const connectedConnection = connections.data?.find(
    (c) => c.id === connectedId,
  );

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title={t("accounts.title")}
        titleId={ACCOUNTS_HEADING_ID}
        headingTabIndex={-1}
        description={t("accounts.description")}
        actions={
          !loading &&
          hasAnything && (
            <>
              <Button
                variant="secondary"
                icon={<Plus aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setManualOpen(true)}
              >
                {t("accounts.addManual")}
              </Button>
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
              <Button onClick={() => navigate({ to: "/admin/integrations" })}>
                {t("accounts.empty.notConfigured.action")}
              </Button>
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
      />
      {managing && (
        <ManageAccountDialog
          key={managing.id}
          account={managing}
          onClose={() => setManaging(null)}
          onSyncStarted={tracking.start}
          syncState={tracking.state(managing.id)}
        />
      )}
    </div>
  );
}
