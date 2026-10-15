import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { ArrowRight, BookOpen, CheckCircle2 } from "lucide-react";
import { useGuide } from "@/app/guide";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import type { SettingView } from "./useSettings";
import { useCallbackUrl, useEnableBankingCertificate } from "./useSettings";
import { CertificateSection } from "./CertificateSection";
import { CallbackUrl } from "./CallbackUrl";
import { PolicyTemplates } from "./PolicyTemplates";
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
 * guide (see EnableBankingGuide).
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
  const [guideOpen, setGuideOpen] = useState(false);
  const guide = useGuide();
  // Docked, the open guide is right beside the card: the button says so and goes there.
  // As a sheet it covers the page, so the button is only seen while the guide is closed.
  const guideBeside =
    guide.open && guide.guideId === "enable-banking" && guide.docked;

  return (
    <div className="grid gap-x-8 gap-y-5 text-sm xl:grid-cols-2">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-text-muted">{t(`${GUIDE_KEY}.intro`)}</p>
        <Button
          variant="secondary"
          className="self-start"
          // Where focus lands when the guide closes and whatever opened it is gone.
          data-guide-entry="enable-banking"
          icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
          onClick={() =>
            guideBeside ? guide.focusGuide() : guide.openGuide("enable-banking")
          }
        >
          {t(
            guideBeside
              ? "settings.ebGuide.openActive"
              : "settings.ebGuide.open",
          )}
        </Button>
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
        {guideOpen && <EnableBankingGuide privateKeyField={privateKeyField} />}
      </details>
    </div>
  );
}

type Env = "sandbox" | "production";

type GuideStep = {
  key:
    | "environment"
    | "keySource"
    | "appInfo"
    | "skipCommands"
    | "certificate"
    | "applicationId"
    | "activate";
  /** Omitted: the step applies to both environments. */
  only?: Env;
  /** What the step says. */
  body: ReactNode;
  /** The thing to copy (or make) at this moment, beside the text when there is room. */
  slot?: ReactNode;
};

const ENVS: Env[] = ["production", "sandbox"];

/** At this container width a step's text and its slot sit side by side. */
const STEP_GRID =
  "grid items-start gap-3 [@container(min-width:44rem)]:grid-cols-[minmax(0,26rem)_minmax(0,36rem)] [@container(min-width:44rem)]:gap-6";

/**
 * The body of "Set up step by step": the environment choice (and, for Production on an
 * http:// install, the https warning), then the control panel's own numbered steps.
 *
 * Steps 1-5 carry the control panel form's numbers, so "4. Use the following commands..."
 * there meets "Skip step 4" here; finpanel's own follow-ups continue as 6 and 7. Steps are
 * data rather than indices: the environment filters them, and the shown number is the
 * position after filtering (the Production-only step is last, so 1-5 never shift).
 *
 * Layout follows its own width, not the viewport (the card is wide on Admin, narrow in the
 * setup wizard): one column when narrow; text | slot per step from 44rem; and from 72rem a
 * sticky left rail holding the choice and the warning beside the steps. The steps stop at
 * max-w-5xl on purpose: wider prose and a wider certificate box read worse, not better.
 */
function EnableBankingGuide({
  privateKeyField,
}: {
  privateKeyField: ReactNode;
}) {
  const { t } = useTranslation();
  const certificate = useEnableBankingCertificate();
  const callback = useCallbackUrl();
  // Changes the guide only. Which environment finpanel talks to follows from the
  // Application ID alone, so nothing here is saved.
  const [env, setEnv] = useState<Env>("production");
  const groupId = useId();

  // Only on a real answer from the server: while loading or on error, never guess.
  const needsHttps =
    env === "production" && !!callback.data?.url.startsWith("http://");

  const text = (key: string) => (
    <p className="max-w-prose">{t(`${GUIDE_KEY}.steps.${key}`)}</p>
  );
  const note = (key: string) => (
    <p className="max-w-prose text-xs text-text-muted">
      {t(`${GUIDE_KEY}.steps.${key}`)}
    </p>
  );

  const steps: GuideStep[] = [
    { key: "environment", body: text(`environment.${env}`) },
    { key: "keySource", body: text("keySource") },
    {
      key: "appInfo",
      body: text("appInfo.text"),
      slot: (
        <div className="flex flex-col gap-3">
          <CallbackUrl />
          {note("appInfo.addressChange")}
          {env === "production" && (
            <>
              <p className="mt-2 max-w-prose">
                {t(`${GUIDE_KEY}.steps.appInfo.production`)}
              </p>
              <PolicyTemplates />
            </>
          )}
        </div>
      ),
    },
    {
      key: "skipCommands",
      body: (
        <>
          {text("skipCommands.text")}
          {note("skipCommands.why")}
        </>
      ),
    },
    {
      key: "certificate",
      body: (
        <>
          {text(certificate.data ? "certificate.copy" : "certificate.generate")}
          {note("certificate.notBrowser")}
        </>
      ),
      slot: <CertificateSection />,
    },
    { key: "applicationId", body: text("applicationId") },
    { key: "activate", only: "production", body: text("activate") },
  ];
  const shown = steps.filter((s) => !s.only || s.only === env);

  return (
    <div className={`${DISCLOSURE_BODY} [container-type:inline-size]`}>
      <div className="flex flex-col gap-5 [@container(min-width:72rem)]:flex-row [@container(min-width:72rem)]:items-start [@container(min-width:72rem)]:gap-8">
        {/* The rail: its own container, so the two options sit side by side only when
            the rail itself is wide (single-column guide), and stack in the 72rem rail. */}
        <div className="flex w-full max-w-3xl flex-col gap-3 [container-type:inline-size] [@container(min-width:72rem)]:sticky [@container(min-width:72rem)]:top-4 [@container(min-width:72rem)]:w-80 [@container(min-width:72rem)]:shrink-0">
          <fieldset>
            <legend className="text-sm font-medium text-text">
              {t(`${GUIDE_KEY}.environment.legend`)}
            </legend>
            <div className="mt-3 grid gap-3 [@container(min-width:44rem)]:grid-cols-2">
              {ENVS.map((value) => (
                <div key={value} className="flex items-start gap-2">
                  <input
                    type="radio"
                    id={`${groupId}-${value}`}
                    name={`${groupId}-env`}
                    value={value}
                    checked={env === value}
                    onChange={() => setEnv(value)}
                    aria-describedby={`${groupId}-${value}-hint`}
                    className="mt-0.5"
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <label
                      htmlFor={`${groupId}-${value}`}
                      className="cursor-pointer text-sm font-medium text-text"
                    >
                      {t(`${GUIDE_KEY}.environment.${value}.label`)}
                    </label>
                    <p
                      id={`${groupId}-${value}-hint`}
                      className="text-xs text-text-muted"
                    >
                      {t(`${GUIDE_KEY}.environment.${value}.hint`)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-text-muted">
              {t(`${GUIDE_KEY}.environment.note`)}
            </p>
          </fieldset>
          {needsHttps && (
            <Alert
              tone="warning"
              role="status"
              title={t(`${GUIDE_KEY}.https.title`)}
            >
              {t(`${GUIDE_KEY}.https.body`)}
            </Alert>
          )}
        </div>
        {/* The steps: a container of their own, so each step's text | slot split follows
            the width the steps actually get (full width, or beside the rail). */}
        <div className="flex min-w-0 max-w-5xl flex-1 flex-col gap-4 [container-type:inline-size]">
          <div className="flex flex-col gap-1">
            <ExternalGuideLink href={t(`${GUIDE_KEY}.link.href`)}>
              {t(`${GUIDE_KEY}.link.text`)}
            </ExternalGuideLink>
            <p className="max-w-prose">{t(`${GUIDE_KEY}.start`)}</p>
          </div>
          <ol
            role="list"
            aria-label={t(`${GUIDE_KEY}.listLabel`)}
            className="flex flex-col gap-5"
          >
            {shown.map((step, i) => (
              <Step key={step.key} n={i + 1}>
                <div className={STEP_GRID}>
                  <div className="flex min-w-0 flex-col gap-1">{step.body}</div>
                  {step.slot && <div className="min-w-0">{step.slot}</div>}
                </div>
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
      </div>
    </div>
  );
}
