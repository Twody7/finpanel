import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Badge } from "@/shared/ui/Badge";
import type { SettingView } from "./useSettings";
import { useEnableBankingCertificate } from "./useSettings";
import { CertificateSection } from "./CertificateSection";
import { CallbackUrl } from "./CallbackUrl";
import { PrivateKeyAdvanced } from "./PrivateKeyAdvanced";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
  ExternalGuideLink,
  Step,
} from "./SettingGuide";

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
    <div className="grid gap-x-8 gap-y-5 text-sm xl:grid-cols-2">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-text-muted">{t(`${GUIDE_KEY}.intro`)}</p>
        <ExternalGuideLink href={t(`${GUIDE_KEY}.link.href`)}>
          {t(`${GUIDE_KEY}.link.text`)}
        </ExternalGuideLink>
      </div>
      <div className="flex flex-col gap-3">
        {appIdField}
        {appId.is_set && appId.value != null && (
          <>
            {/* w-fit, not items-start on the column: the column also stretches the App ID
                field above to max-w-xl, and items-start would collapse that too. */}
            <div className="w-fit max-w-full">
              <Badge
                tone="success"
                icon={
                  <CheckCircle2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-success"
                  />
                }
              >
                {t("settings.eb.connected", { id: String(appId.value) })}
              </Badge>
            </div>
            {/* Without this, the operator finishes setup here with no signal that the next
                step - connecting an actual bank - lives in a different tab. */}
            <AppLink
              to="/admin/accounts"
              className="link inline-flex w-fit items-center gap-1"
            >
              {t("settings.eb.nextStep")}
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </AppLink>
          </>
        )}
        {actions}
      </div>
      <details
        open={guideOpen}
        onToggle={(e) => setGuideOpen(e.currentTarget.open)}
        className={`${DISCLOSURE} xl:col-span-2`}
      >
        <summary className={DISCLOSURE_SUMMARY}>
          <DisclosureChevron />
          {t("settings.guide.title")}
        </summary>
        {guideOpen && (
          <div className={`${DISCLOSURE_BODY} flex flex-col gap-4`}>
            <ol role="list" className="flex max-w-3xl flex-col gap-4">
              {steps.map((step, i) => (
                <Step key={i} n={i + 1}>
                  {/* Step 1 depends on state: a fresh install generates, an existing one copies. */}
                  <p className="max-w-prose">
                    {i === 0 && certificate.data
                      ? t("settings.eb.step1Existing")
                      : step}
                  </p>
                  {i === 0 && (
                    <div className="mt-3">
                      <CertificateSection />
                    </div>
                  )}
                  {i === 3 && (
                    <div className="mt-3">
                      <CallbackUrl />
                    </div>
                  )}
                </Step>
              ))}
            </ol>
            {certificate.data && (
              <p className="text-xs text-text-muted">
                {t("settings.eb.keyStatus", {
                  fingerprint: certificate.data.fingerprint,
                })}
              </p>
            )}
            <PrivateKeyAdvanced>{privateKeyField}</PrivateKeyAdvanced>
          </div>
        )}
      </details>
    </div>
  );
}
