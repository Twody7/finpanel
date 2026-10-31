import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, RefreshCw } from "lucide-react";
import { useGuide } from "@/app/guide";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { CertificateError } from "./CertificateError";
import { CopyValue } from "@/shared/ui/CopyValue";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "./SettingGuide";
import { stepNumber } from "./ebGuide/steps";
import { useEbGuideProgress } from "./ebGuide/useEbGuideProgress";
import { useEnableBankingCertificate, useGenerateKeypair } from "./useSettings";

/**
 * Where the Enable Banking signing key is managed, collapsed under the card: its certificate
 * and fingerprint, Regenerate (which invalidates the registered application, so behind a
 * confirm), and bringing your own private key. The setup guide only makes the key the first
 * time; everything that changes or replaces it lives here, in one place.
 *
 * Mounted only while open, so the private key field and the certificate aren't in the page
 * until asked for.
 */
export function SigningKeySection({
  privateKeyField,
}: {
  /** The private key SettingField, rendered by the caller (it owns the group's drafts). */
  privateKeyField: ReactNode;
}) {
  const { t } = useTranslation();
  const certificate = useEnableBankingCertificate();
  const generate = useGenerateKeypair();
  const { openGuide } = useGuide();
  const { env } = useEbGuideProgress();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cert = certificate.data;
  // Read failed and nothing known: whether a key exists is unknown (a 404 is "none", null).
  const unknown = certificate.isError && !cert;
  const guideStep = stepNumber(env ?? "production", "certificate");

  async function regenerate() {
    setError(null);
    try {
      await generate.mutateAsync();
      setConfirmOpen(false);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className={`${DISCLOSURE} [@container(min-width:48rem)]:col-span-2`}
    >
      <summary className={DISCLOSURE_SUMMARY}>
        <DisclosureChevron />
        <span className="shrink-0">{t("settings.eb.signingKey.title")}</span>
        {!certificate.isPending && (
          <span className="flex min-w-0 items-center gap-1.5 font-normal text-text-muted">
            {unknown ? (
              t("settings.eb.signingKey.unknown")
            ) : cert ? (
              <>
                <span className="shrink-0">
                  {t("settings.eb.signingKey.set")}
                </span>
                {/* The full fingerprint, cut to fit: it is shown whole inside. */}
                <code className="min-w-0 max-w-[9rem] truncate font-mono text-xs">
                  {cert.fingerprint}
                </code>
              </>
            ) : (
              t("settings.eb.signingKey.notSet")
            )}
          </span>
        )}
      </summary>
      {open && (
        <div className={`${DISCLOSURE_BODY} flex flex-col gap-5 text-sm`}>
          {unknown ? (
            <div className="max-w-xl">
              <CertificateError certificate={certificate} />
            </div>
          ) : cert ? (
            <div className="flex max-w-xl flex-col gap-3">
              <CopyValue
                kind="code"
                label={t("settings.eb.certificate")}
                value={cert.certificate_pem}
                copyLabel={t("settings.eb.copyLabel.certificate")}
              />
              <p className="flex flex-wrap gap-x-2 text-xs text-text">
                <span>{t("settings.eb.fingerprint")}</span>
                <code className="break-all font-mono">{cert.fingerprint}</code>
              </p>
              {/* Regenerating invalidates the registered application: destructive, so behind
                  the confirm, but outlined, since nothing here asks for it. */}
              <Button
                variant="danger-outline"
                className="self-start"
                icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setConfirmOpen(true)}
              >
                {t("settings.eb.regenerate")}
              </Button>
            </div>
          ) : (
            !certificate.isPending && (
              <div className="flex flex-col items-start gap-2">
                <p className="max-w-prose text-text">
                  {t("settings.eb.signingKey.notSetBody", { n: guideStep })}
                </p>
                <Button
                  variant="secondary"
                  icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
                  onClick={() =>
                    openGuide("enable-banking", { step: "certificate" })
                  }
                >
                  {t("settings.probe.openGuideAt", { n: guideStep })}
                </Button>
              </div>
            )
          )}
          {/* While the confirm dialog is open its error shows inside it, not behind it. */}
          {error && !confirmOpen && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
          <section className="flex flex-col gap-3 border-t border-border pt-4">
            <h4 className="font-medium text-text">
              {t("settings.eb.signingKey.ownKey")}
            </h4>
            <p className="max-w-prose text-text-muted">
              {t("settings.eb.advancedIntro")}
            </p>
            {privateKeyField}
            <ul className="flex max-w-prose flex-col gap-1 text-xs text-text-muted">
              <li>{t("settings.eb.advancedReplaceHelp")}</li>
              <li>{t("settings.eb.advancedClearHelp")}</li>
            </ul>
          </section>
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
            onConfirm={() => void regenerate()}
          />
        </div>
      )}
    </details>
  );
}
