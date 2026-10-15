import { useTranslation } from "react-i18next";
import { BookOpen } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import { AppLink } from "@/app/AppLink";
import { useGuide } from "@/app/guide";
import { RedirectUrl } from "@/features/settings/RedirectUrl";
import { EB_LABELS } from "@/features/settings/ebGuide/ebLabels";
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
 * button when that is the problem, and offers the setup guide (at "If something goes wrong")
 * beside the link to Integrations. The guide opens only on Integrations, so its button goes
 * there first (`openGuide`). Any other error falls back to a plain alert with the server's own
 * sentence.
 */
export function ProviderErrorAlert({
  error,
  onOpenGuide,
}: {
  error: unknown;
  /**
   * Runs before the guide opens. A dialog around the alert closes itself here, before the
   * move to Integrations.
   */
  onOpenGuide?: () => void;
}) {
  const { t } = useTranslation();
  const { openGuide } = useGuide();
  const integrations = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        variant="secondary"
        size="sm"
        icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
        onClick={() => {
          onOpenGuide?.();
          openGuide("enable-banking", { step: "troubleshoot" });
        }}
      >
        {t("settings.ebGuide.openGuide")}
      </Button>
      <AppLink to="/admin/integrations" className="link">
        {t("accounts.sync.openIntegrations")}
      </AppLink>
    </div>
  );

  if (isRedirectNotAllowed(error)) {
    return (
      <Alert
        tone="danger"
        role="alert"
        title={t("accounts.error.redirectRefusedTitle")}
        action={integrations}
      >
        <p>
          {t("accounts.error.redirectRefusedBody", {
            field: EB_LABELS.fieldRedirect,
            edit: EB_LABELS.edit,
          })}
        </p>
        <div className="mt-2">
          <RedirectUrl />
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
