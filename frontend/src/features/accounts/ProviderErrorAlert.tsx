import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { errorMessage } from "@/shared/api/errorMessage";
import { AppLink } from "@/app/AppLink";
import { CallbackUrl } from "@/features/settings/CallbackUrl";
import {
  isProviderMisconfigured,
  isRedirectNotAllowed,
} from "./providerErrors";

/** True for the two refusals this alert explains; any other error keeps its usual handling. */
export const isProviderRefusal = (e: unknown): boolean =>
  isRedirectNotAllowed(e) || isProviderMisconfigured(e);

/**
 * Enable Banking refused to start (or restart) a connection, and the fix lives in its control
 * panel or in Integrations, not here. Names the problem, shows the address to allow with a copy
 * button when that is the problem, and links to the guide. Any other error falls back to a
 * plain alert with the server's own sentence.
 */
export function ProviderErrorAlert({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const integrations = (
    <AppLink to="/admin/integrations" className="link">
      {t("accounts.sync.openIntegrations")}
    </AppLink>
  );

  if (isRedirectNotAllowed(error)) {
    return (
      <Alert
        tone="danger"
        role="alert"
        title={t("accounts.error.redirectRefusedTitle")}
        action={integrations}
      >
        <p>{t("accounts.error.redirectRefusedBody")}</p>
        <div className="mt-2">
          <CallbackUrl />
        </div>
      </Alert>
    );
  }

  if (isProviderMisconfigured(error)) {
    return (
      <Alert
        tone="danger"
        role="alert"
        title={t("accounts.error.providerConfigTitle")}
        action={integrations}
      >
        {errorMessage(error, t)}
      </Alert>
    );
  }

  return (
    <Alert tone="danger" role="alert">
      {errorMessage(error, t)}
    </Alert>
  );
}
