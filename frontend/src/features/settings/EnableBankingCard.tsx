import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/Badge";
import type { SettingView } from "./useSettings";
import { useEnableBankingCertificate } from "./useSettings";
import { CertificateSection } from "./CertificateSection";
import { CallbackUrl } from "./CallbackUrl";
import { PrivateKeyAdvanced } from "./PrivateKeyAdvanced";

const GUIDE_KEY = "settings.guide.enable_banking";

type Props = {
  /** The Application ID setting, used only to render the "Connected" badge. */
  appId: SettingView;
  /** The Application ID SettingField, rendered by the caller so it shares the group's draft state. */
  appIdField: ReactNode;
  /** The private key SettingField, rendered by the caller and placed inside the advanced section. */
  privateKeyField: ReactNode;
  /**
   * The group's Save / Test connection / probe-result row, rendered by the caller (it owns
   * the draft, saving and probe state) and placed under the Application ID field instead of
   * below the whole card - so it sits directly under the field it acts on.
   */
  actions: ReactNode;
};

/**
 * The whole Enable Banking settings card: prose + external link in the left column, the
 * Application ID field with its Connected badge, next-step link and the group's Save/Test
 * row in the right column, and - spanning both, below them - the "Set up step by step"
 * guide (with the certificate generator inline after step 1 and this install's callback
 * URL inline at step 4).
 *
 * The guide is a controlled <details> so its contents (including the certificate textarea
 * and the advanced "bring your own private key" section) are not mounted until opened.
 */
export function EnableBankingCard({
  appId,
  appIdField,
  privateKeyField,
  actions,
}: Props) {
  const { t } = useTranslation();
  const certificate = useEnableBankingCertificate();
  const [guideOpen, setGuideOpen] = useState(false);
  const steps = t(`${GUIDE_KEY}.steps`, { returnObjects: true }) as string[];

  return (
    <div className="grid gap-x-6 gap-y-3 text-sm xl:grid-cols-2">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-text-muted">{t(`${GUIDE_KEY}.intro`)}</p>
        <a
          href={t(`${GUIDE_KEY}.link.href`)}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent underline"
        >
          {t(`${GUIDE_KEY}.link.text`)}
        </a>
      </div>
      <div className="flex flex-col gap-2">
        {appIdField}
        {appId.is_set && appId.value != null && (
          <>
            {/* w-fit, not items-start on the column: the column also stretches the App ID
                field above to max-w-xl, and items-start would collapse that too. */}
            <div className="w-fit">
              <Badge tone="positive">
                {t("settings.eb.connected", { id: String(appId.value) })}
              </Badge>
            </div>
            {/* Without this, the operator finishes setup here with no signal that the next
                step - connecting an actual bank - lives in a different tab. */}
            <a href="/admin/accounts" className="text-accent underline w-fit">
              {t("settings.eb.nextStep")}
            </a>
          </>
        )}
        {actions}
      </div>
      <details
        open={guideOpen}
        onToggle={(e) => setGuideOpen(e.currentTarget.open)}
        className="rounded border border-text-muted/20 bg-surface p-3 xl:col-span-2"
      >
        <summary className="cursor-pointer font-medium">
          {t("settings.guide.title")}
        </summary>
        {guideOpen && (
          <>
            <ol className="mt-2 flex max-w-prose flex-col gap-3 list-decimal pl-5">
              {steps.map((step, i) => (
                <li key={i}>
                  {/* Step 1 depends on state: a fresh install generates, an existing one copies. */}
                  {i === 0 && certificate.data
                    ? t("settings.eb.step1Existing")
                    : step}
                  {i === 0 && (
                    <div className="mt-2">
                      <CertificateSection />
                    </div>
                  )}
                  {i === 3 && (
                    <div className="mt-2">
                      <CallbackUrl />
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {certificate.data && (
              <p className="mt-3 text-xs text-text-muted">
                {t("settings.eb.keyStatus", {
                  fingerprint: certificate.data.fingerprint,
                })}
              </p>
            )}
            <div className="mt-3">
              <PrivateKeyAdvanced>{privateKeyField}</PrivateKeyAdvanced>
            </div>
          </>
        )}
      </details>
    </div>
  );
}
