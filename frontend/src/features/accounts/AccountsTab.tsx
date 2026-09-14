import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useNavigateFn } from "@/app/navigate";
import {
  useAccounts,
  useConnections,
  useEnableBankingConfigured,
} from "./useAccounts";

export function AccountsTab() {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  // The open flags themselves are read by the dialogs Tasks 15 and 16 add; for now only
  // their setters are wired, to the buttons below.
  const [, setConnectOpen] = useState(false);
  const [, setManualOpen] = useState(false);
  const { configured, isPending: configPending } = useEnableBankingConfigured();
  const accounts = useAccounts();
  const connections = useConnections();

  const loading = configPending || accounts.isPending || connections.isPending;
  const hasAnything =
    (accounts.data?.length ?? 0) > 0 || (connections.data?.length ?? 0) > 0;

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
    </div>
  );
}
