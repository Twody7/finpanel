import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import type { useEnableBankingCertificate } from "./useSettings";

/**
 * The signing key couldn't be read (anything but "there is none", which is a 404). finpanel
 * then can't tell whether a key exists, so nothing may say there is none or offer to make one:
 * "Generate key pair" replaces the stored key and invalidates the registered application.
 */
export function CertificateError({
  certificate,
}: {
  /** The caller's query: retrying it here re-reads it there. */
  certificate: ReturnType<typeof useEnableBankingCertificate>;
}) {
  const { t } = useTranslation();
  return (
    <Alert
      tone="danger"
      role="alert"
      className="w-full"
      action={
        <Button
          variant="secondary"
          size="sm"
          loading={certificate.isFetching}
          onClick={() => void certificate.refetch()}
        >
          {t("settings.eb.certificateRetry")}
        </Button>
      }
    >
      {t("settings.eb.certificateError")}
    </Alert>
  );
}
