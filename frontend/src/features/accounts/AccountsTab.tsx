import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useNavigateFn } from "@/app/navigate";
import { AccountsList } from "./AccountsList";
import {
  useAccounts,
  useConnections,
  useEnableBankingConfigured,
  type Account,
} from "./useAccounts";

export function AccountsTab() {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  // The open flags themselves are read by the dialogs Tasks 15 and 16 add; for now only
  // their setters are wired, to the buttons below.
  const [, setConnectOpen] = useState(false);
  const [, setManualOpen] = useState(false);
  // The per-account dialog Task 16 adds reads `managing`; only the setter is wired for now.
  const [, setManaging] = useState<Account | null>(null);
  const { configured, isPending: configPending } = useEnableBankingConfigured();
  const accounts = useAccounts();
  const connections = useConnections();

  const loading = configPending || accounts.isPending || connections.isPending;
  const hasAnything =
    (accounts.data?.length ?? 0) > 0 || (connections.data?.length ?? 0) > 0;
  // Task 17 supplies the real value, read off the ?connected= redirect param.
  const highlight = null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{t("accounts.title")}</h2>
        {!loading && hasAnything && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setManualOpen(true)}>
              {t("accounts.addManual")}
            </Button>
            {configured && (
              <Button onClick={() => setConnectOpen(true)}>
                {t("accounts.connect")}
              </Button>
            )}
          </div>
        )}
      </div>

      {!loading && !hasAnything && !configured && (
        // The prerequisite lives in a different tab, and nothing else says so. Routing
        // there beats a button that fails on click.
        <EmptyState
          title={t("accounts.empty.notConfigured.title")}
          body={t("accounts.empty.notConfigured.body")}
          action={
            <div className="flex gap-2">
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
          title={t("accounts.empty.none.title")}
          body={t("accounts.empty.none.body")}
          action={
            <div className="flex gap-2">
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
          onAddManual={() => setManualOpen(true)}
          onConnect={() => setConnectOpen(true)}
          highlightConnectionId={highlight}
        />
      )}
    </div>
  );
}
