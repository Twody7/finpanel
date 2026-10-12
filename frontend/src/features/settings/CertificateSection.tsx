import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, RefreshCw } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { CONTROL } from "@/shared/ui/field";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { useEnableBankingCertificate, useGenerateKeypair } from "./useSettings";

/**
 * The "generate a key pair for me" half of the Enable Banking card: a button that
 * generates a 2048-bit RSA key pair server-side and shows the resulting public key,
 * plus copy/regenerate actions once one exists. The private key itself is never sent
 * to, or held by, this component - only the derived self-signed certificate and its fingerprint.
 *
 * Rendered inline inside the "Set up step by step" guide, at step 5: the control panel's
 * "Put your newly generated public certificate here.".
 */
export function CertificateSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const certificate = useEnableBankingCertificate();
  const generate = useGenerateKeypair();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doGenerate() {
    setError(null);
    try {
      await generate.mutateAsync();
      setConfirmOpen(false);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  async function copy() {
    if (!certificate.data) return;
    try {
      await navigator.clipboard.writeText(certificate.data.certificate_pem);
      toast.push({ kind: "success", message: t("settings.eb.copied") });
    } catch {
      /* clipboard unavailable; the key remains visible to copy by hand */
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {!certificate.data && (
        <div className="flex flex-col items-start gap-2">
          <Button
            type="button"
            loading={generate.isPending}
            onClick={() => void doGenerate()}
          >
            {t("settings.eb.generate")}
          </Button>
          <p className="max-w-prose text-xs text-text-muted">
            {t("settings.eb.alternative")}
          </p>
        </div>
      )}
      {certificate.data && (
        // Key material: a calm panel that draws the eye without alarm. Body-colour text
        // throughout, since muted text on this fill falls short of AA.
        <div className="flex flex-col gap-3 rounded-md bg-surface-subtle p-4 text-text">
          <label htmlFor="eb-certificate-pem" className="text-sm font-medium">
            {t("settings.eb.certificate")}
          </label>
          <textarea
            id="eb-certificate-pem"
            readOnly
            value={certificate.data.certificate_pem}
            className={`${CONTROL} min-h-24 w-full max-w-xl py-2 font-mono text-xs`}
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span>{t("settings.eb.fingerprint")}</span>
            <code className="break-all font-mono">
              {certificate.data.fingerprint}
            </code>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              icon={<Copy aria-hidden="true" className="h-4 w-4" />}
              aria-label={t("settings.eb.copyCertificateLabel")}
              onClick={() => void copy()}
            >
              {t("settings.eb.copy")}
            </Button>
            {/* Regenerating invalidates the registered application: destructive, so
                danger, behind the confirm below - but outlined, since Copy is what this
                step needs and a filled red button would outshout it. */}
            <Button
              type="button"
              variant="danger-outline"
              icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
              onClick={() => setConfirmOpen(true)}
            >
              {t("settings.eb.regenerate")}
            </Button>
          </div>
        </div>
      )}
      {/* While the confirm dialog is open its error shows inside it, not behind it. */}
      {error && !confirmOpen && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title={t("settings.eb.regenerateTitle")}
        body={t("settings.eb.regenerateWarning")}
        confirmLabel={t("settings.eb.regenerate")}
        loading={generate.isPending}
        error={error}
        onCancel={() => {
          setConfirmOpen(false);
          setError(null);
        }}
        onConfirm={() => void doGenerate()}
      />
    </div>
  );
}
