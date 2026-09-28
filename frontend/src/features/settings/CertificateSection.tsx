import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { useEnableBankingCertificate, useGenerateKeypair } from "./useSettings";

/**
 * The "generate a key pair for me" half of the Enable Banking card: a button that
 * generates a 2048-bit RSA key pair server-side and shows the resulting public key,
 * plus copy/regenerate actions once one exists. The private key itself is never sent
 * to, or held by, this component - only the derived self-signed certificate and its fingerprint.
 *
 * Rendered inline inside the "Set up step by step" guide, right after step 1.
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
        <div>
          <Button
            type="button"
            loading={generate.isPending}
            onClick={() => void doGenerate()}
          >
            {t("settings.eb.generate")}
          </Button>
          <p className="text-xs text-text-muted">
            {t("settings.eb.alternative")}
          </p>
        </div>
      )}
      {certificate.data && (
        <div className="flex flex-col gap-2 rounded border border-text-muted/20 p-3">
          <label htmlFor="eb-certificate-pem" className="text-sm font-medium">
            {t("settings.eb.certificate")}
          </label>
          <textarea
            id="eb-certificate-pem"
            readOnly
            value={certificate.data.certificate_pem}
            className="w-full max-w-xl min-h-24 rounded border border-text-muted/30 bg-surface-muted px-3 py-2 font-mono text-xs outline-none"
          />
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <span>{t("settings.eb.fingerprint")}</span>
            <code>{certificate.data.fingerprint}</code>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => void copy()}
            >
              {t("settings.eb.copy")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirmOpen(true)}
            >
              {t("settings.eb.regenerate")}
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={t("settings.eb.regenerateTitle")}
      >
        <p className="text-sm">{t("settings.eb.regenerateWarning")}</p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setConfirmOpen(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={generate.isPending}
            onClick={() => void doGenerate()}
          >
            {t("settings.eb.regenerate")}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
