import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useGuide } from "@/app/guide";
import { useNavigateFn } from "@/app/navigate";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button, buttonClass } from "@/shared/ui/Button";
import { CopyValue } from "@/shared/ui/CopyValue";
import { Input } from "@/shared/ui/Input";
import { Skeleton } from "@/shared/ui/Skeleton";
import { CertificateError } from "../CertificateError";
import { RedirectUrl } from "../RedirectUrl";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "../SettingGuide";
import { ExternalGuideLink } from "@/shared/guide/ExternalGuideLink";
import { useGenerateKeypair } from "../useSettings";
import { EB_LABELS } from "./ebLabels";
import { GuideFieldTable, type FieldRow } from "./GuideFieldTable";
import {
  DerivedState,
  DoneWhen,
  GuideStep,
  ManualTick,
  useEbCopy,
} from "./GuideStep";
import { OpenEbButton } from "./OpenEbButton";
import { DOCS_BASE, shotsFor, STEPS, type Env, type StepId } from "./steps";
import { progressActions, useEbGuideProgress } from "./useEbGuideProgress";
import { APP_ID_KEY, type EbGuideStatus } from "./useEbGuideStatus";
import { useFinpanelAddress } from "./useFinpanelAddress";

/** The Application ID field on the Enable Banking card: SettingField's id, `setting-<key>`. */
export const APP_ID_FIELD_ID = `setting-${APP_ID_KEY}`;

const POLICY_TEXT = "settings.guide.enable_banking.policies";

type StepProps = { status: EbGuideStatus };

const shotsOf = (id: StepId, env: Env) =>
  shotsFor(
    STEPS.find((s) => s.id === id)!,
    env,
  );

/** The current step's content, from the manifest's id. */
export function StepContent({
  id,
  status,
}: {
  id: StepId;
  status: EbGuideStatus;
}) {
  switch (id) {
    case "choose":
      return <ChooseStep status={status} />;
    case "policies":
      return <PoliciesStep status={status} />;
    case "start":
      return <StartStep status={status} />;
    case "key":
      return <KeyStep status={status} />;
    case "details":
      return <DetailsStep status={status} />;
    case "certificate":
      return <CertificateStep status={status} />;
    case "appId":
      return <AppIdStep status={status} />;
    case "link":
      return <LinkStep status={status} />;
    case "connect":
      return <ConnectStep status={status} />;
  }
}

/** A step only Enable Banking can see: the person ticks it. */
function Manual({ id, text }: { id: StepId; text: string }) {
  const progress = useEbGuideProgress();
  return (
    <DoneWhen text={text}>
      <ManualTick
        checked={progress.ticked.includes(id)}
        onChange={(on) => progressActions.setTicked(id, on)}
      />
    </DoneWhen>
  );
}

function ChooseStep({ status }: StepProps) {
  const { t } = useTranslation();
  const ebt = useEbCopy(status.env);
  const address = useFinpanelAddress();
  const name = useId();
  const picked = status.progress.env;
  const https = address.redirect?.startsWith("https://");

  const intro = (
    <>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3 font-medium text-text">
          {ebt("steps.choose.legend")}
        </legend>
        {(["production", "sandbox"] as const).map((value) => (
          <div key={value} className="flex items-start gap-2">
            <input
              type="radio"
              id={`${name}-${value}`}
              name={`${name}-env`}
              value={value}
              checked={picked === value}
              onChange={() => progressActions.setEnv(value)}
              aria-describedby={`${name}-${value}-hint`}
              className="mt-0.5 h-4 w-4"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <label
                htmlFor={`${name}-${value}`}
                className="cursor-pointer font-medium text-text"
              >
                {t(`settings.ebGuide.env.${value}`)}
              </label>
              <p
                id={`${name}-${value}-hint`}
                className="text-xs text-text-muted"
              >
                {ebt(`steps.choose.${value}Hint`)}
              </p>
            </div>
          </div>
        ))}
        <p className="text-xs text-text-muted">
          {ebt("steps.choose.notSaved")}
        </p>
      </fieldset>
      <p className="text-text">{ebt("steps.choose.cantMove")}</p>
      {/* Only on the server's answer: while it loads or fails, nothing is guessed. */}
      {picked === "production" &&
        address.base &&
        (https ? (
          <p className="flex items-start gap-1.5 text-text">
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-success"
            />
            <span className="min-w-0 break-words">
              {ebt("steps.choose.httpsOk", { url: address.base })}
            </span>
          </p>
        ) : (
          <Alert
            tone="warning"
            role="status"
            title={ebt("steps.choose.httpsBad.title")}
            action={
              <ExternalGuideLink href={`${DOCS_BASE}https.md`}>
                {ebt("steps.choose.httpsBad.link")}
              </ExternalGuideLink>
            }
          >
            {ebt("steps.choose.httpsBad.body", { url: address.base })}
          </Alert>
        ))}
    </>
  );

  return (
    <GuideStep
      title={ebt("steps.choose.title")}
      intro={intro}
      doneWhen={
        <DoneWhen text={ebt("steps.choose.done")}>
          <DerivedState done={status.done.choose} />
        </DoneWhen>
      }
    />
  );
}

/** A public address of this finpanel, to copy: nothing is offered until the server answers. */
function AddressCopy({
  label,
  value,
  copyLabel,
  pending,
}: {
  label: string;
  value: string | null;
  copyLabel: string;
  pending: boolean;
}) {
  if (pending)
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-text">{label}</p>
        <Skeleton className="h-10" />
      </div>
    );
  if (!value) return null;
  return <CopyValue label={label} value={value} copyLabel={copyLabel} />;
}

function PoliciesStep({ status }: StepProps) {
  const { t } = useTranslation();
  const ebt = useEbCopy(status.env);
  const address = useFinpanelAddress();
  const detailsStep = status.numberOf("details");
  const [fallbackOpen, setFallbackOpen] = useState(
    Object.keys(status.progress.policyLinks).length > 0,
  );

  const copy = (
    <>
      <AddressCopy
        label={ebt("steps.policies.privacyUrl")}
        value={address.privacy}
        copyLabel={t("settings.eb.copyLabel.privacyLink")}
        pending={address.isPending}
      />
      <AddressCopy
        label={ebt("steps.policies.termsUrl")}
        value={address.terms}
        copyLabel={t("settings.eb.copyLabel.termsLink")}
        pending={address.isPending}
      />
      {!address.isPending && !address.base && (
        <Alert tone="danger" role="alert">
          {address.redirect
            ? // Read, but not built the way the pages' addresses are worked out from it.
              ebt("steps.policies.noAddress")
            : t("settings.eb.redirectError")}
        </Alert>
      )}
    </>
  );

  const fallback = (
    <div className="flex flex-col gap-3">
      <p className="text-text">{ebt("steps.policies.fallback")}</p>
      <details
        open={fallbackOpen}
        onToggle={(e) => setFallbackOpen(e.currentTarget.open)}
        className={DISCLOSURE}
      >
        <summary className={DISCLOSURE_SUMMARY}>
          <DisclosureChevron />
          {ebt("steps.policies.fallbackTitle")}
        </summary>
        {fallbackOpen && (
          <div className={`${DISCLOSURE_BODY} flex flex-col gap-4`}>
            <p className="text-xs text-text-muted">
              {ebt("steps.policies.edit")}
            </p>
            <CopyValue
              kind="text"
              label={ebt("steps.policies.privacyText")}
              value={t(`${POLICY_TEXT}.privacy.text`)}
              copyLabel={t("settings.eb.copyLabel.privacyText")}
            />
            <CopyValue
              kind="text"
              label={ebt("steps.policies.termsText")}
              value={t(`${POLICY_TEXT}.terms.text`)}
              copyLabel={t("settings.eb.copyLabel.termsText")}
            />
            <p className="text-text">
              {ebt("steps.policies.do3", { detailsStep })}
            </p>
            <PolicyLinkInput which="privacy" status={status} />
            <PolicyLinkInput which="terms" status={status} />
            <p className="text-xs text-text-muted">
              {ebt("steps.policies.linksHint")}
            </p>
          </div>
        )}
      </details>
    </div>
  );

  return (
    <GuideStep
      title={ebt("steps.policies.title")}
      intro={<p className="text-text">{ebt("steps.policies.why")}</p>}
      doItems={[
        ebt("steps.policies.do1"),
        ebt("steps.policies.do2", { detailsStep }),
      ]}
      copy={copy}
      extra={fallback}
      doneWhen={<Manual id="policies" text={ebt("steps.policies.done")} />}
    />
  );
}

/** A full https:// link with a host, the only kind Enable Banking's form takes. */
export function isHttpsLink(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}

/** A link to the person's own copy of a text. Checked when they leave the field, never while typing. */
function PolicyLinkInput({
  which,
  status,
}: {
  which: "privacy" | "terms";
  status: EbGuideStatus;
}) {
  const ebt = useEbCopy(status.env);
  const [draft, setDraft] = useState(status.progress.policyLinks[which] ?? "");
  const [error, setError] = useState<string>();

  function commit() {
    const value = draft.trim();
    if (value && !isHttpsLink(value)) {
      setError(ebt("steps.policies.linkError"));
      // The link stored before this edit isn't the person's link any more: step 5 offers
      // finpanel's own page until they enter a valid one.
      progressActions.setPolicyLink(which, "");
      return;
    }
    progressActions.setPolicyLink(which, value);
  }

  return (
    <Input
      className="w-full"
      type="url"
      inputMode="url"
      autoComplete="off"
      label={ebt(`steps.policies.${which}Link`)}
      value={draft}
      error={error}
      onChange={(e) => {
        setDraft(e.target.value);
        setError(undefined);
      }}
      onBlur={commit}
    />
  );
}

function StartStep({ status }: StepProps) {
  const ebt = useEbCopy(status.env);
  return (
    <GuideStep
      title={ebt("steps.start.title")}
      need={ebt("steps.start.need")}
      doItems={[
        ebt("steps.start.do1"),
        ebt("steps.start.do2"),
        ebt("steps.start.do3"),
      ]}
      afterDo={<OpenEbButton />}
      shots={shotsOf("start", status.env)}
      doneWhen={<Manual id="start" text={ebt("steps.start.done")} />}
    />
  );
}

function KeyStep({ status }: StepProps) {
  const ebt = useEbCopy(status.env);
  return (
    <GuideStep
      title={ebt("steps.key.title")}
      doItems={[ebt("steps.key.do1")]}
      afterDo={
        <>
          <p className="font-medium text-text">{ebt("steps.key.do1note")}</p>
          <p className="text-xs text-text-muted">{ebt("steps.key.why")}</p>
        </>
      }
      shots={shotsOf("key", status.env)}
      doneWhen={<Manual id="key" text={ebt("steps.key.done")} />}
    />
  );
}

function DetailsStep({ status }: StepProps) {
  const { t } = useTranslation();
  const ebt = useEbCopy(status.env);
  const address = useFinpanelAddress();
  const policiesStep = status.numberOf("policies");
  const links = status.progress.policyLinks;
  const linkValue = (which: "privacy" | "terms") => {
    const value = links[which] ?? address[which];
    return value ? (
      <CopyValue
        value={value}
        copyLabel={t(`settings.eb.copyLabel.${which}Link`)}
      />
    ) : address.isPending ? (
      <Skeleton className="h-10" />
    ) : undefined;
  };

  const rows: FieldRow[] = [
    {
      label: EB_LABELS.fieldName,
      what: ebt("steps.details.name"),
      value: (
        <CopyValue
          value={ebt("steps.details.nameValue")}
          copyLabel={t("settings.eb.copyLabel.name")}
        />
      ),
    },
    {
      label: EB_LABELS.fieldRedirect,
      what: ebt("steps.details.redirect"),
      value: <RedirectUrl />,
    },
  ];
  if (status.env === "production")
    rows.push(
      {
        label: EB_LABELS.fieldDescription,
        what: ebt("steps.details.description"),
        value: (
          <CopyValue
            value={ebt("steps.details.description")}
            copyLabel={t("settings.eb.copyLabel.description")}
          />
        ),
      },
      { label: EB_LABELS.fieldEmail, what: ebt("steps.details.email") },
      {
        label: EB_LABELS.fieldPrivacy,
        what: ebt("steps.details.privacy", { policiesStep }),
        value: linkValue("privacy"),
      },
      {
        label: EB_LABELS.fieldTerms,
        what: ebt("steps.details.terms", { policiesStep }),
        value: linkValue("terms"),
      },
    );

  return (
    <GuideStep
      title={ebt("steps.details.title")}
      doItems={[ebt("steps.details.do1"), ebt("steps.details.do2")]}
      copy={<GuideFieldTable rows={rows} />}
      shots={shotsOf("details", status.env)}
      doneWhen={<Manual id="details" text={ebt("steps.details.done")} />}
    />
  );
}

function CertificateStep({ status }: StepProps) {
  const { t } = useTranslation();
  const ebt = useEbCopy(status.env);
  const generate = useGenerateKeypair();
  const [error, setError] = useState<string | null>(null);
  const certificate = status.certificate;
  const cert = certificate.data;
  // Only a real "none" (the server's 404) means no key. A read that failed says nothing about
  // the key, and Generate would replace one that exists.
  const noKey = cert === null && !certificate.isError;
  const unknown = !cert && certificate.isError;

  async function doGenerate() {
    setError(null);
    try {
      await generate.mutateAsync();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  const copy = unknown ? (
    <CertificateError certificate={certificate} />
  ) : certificate.isPending ? (
    <Skeleton className="h-24" />
  ) : cert ? (
    <CopyValue
      kind="code"
      label={t("settings.eb.certificate")}
      value={cert.certificate_pem}
      copyLabel={t("settings.eb.copyLabel.certificate")}
    />
  ) : (
    <div className="flex flex-col items-start gap-2">
      {/* The one primary while there is no key: the footer's button turns secondary. */}
      <Button loading={generate.isPending} onClick={() => void doGenerate()}>
        {t("settings.eb.generate")}
      </Button>
      {error && (
        <Alert tone="danger" role="alert" className="w-full">
          {error}
        </Alert>
      )}
    </div>
  );

  return (
    <GuideStep
      title={ebt("steps.certificate.title")}
      doItems={[
        ...(noKey ? [ebt("steps.certificate.do0")] : []),
        ebt("steps.certificate.do1"),
        ebt("steps.certificate.do2"),
        ebt("steps.certificate.do3"),
      ]}
      copy={copy}
      extra={
        <p className="text-xs text-text-muted">
          {ebt("steps.certificate.note")}
        </p>
      }
      shots={shotsOf("certificate", status.env)}
      doneWhen={
        <DoneWhen text={ebt("steps.certificate.done")}>
          {cert ? (
            <ManualTick
              checked={status.done.certificate}
              onChange={(on) =>
                progressActions.setTicked("certificate", on, cert.fingerprint)
              }
            />
          ) : (
            <DerivedState
              done={false}
              reason={noKey ? ebt("steps.certificate.noKey") : undefined}
            />
          )}
        </DoneWhen>
      }
    />
  );
}

/** Puts focus in the card's Application ID field; false when it isn't on this page. */
function focusAppIdField(): boolean {
  const field = document.getElementById(APP_ID_FIELD_ID);
  if (!field) return false;
  field.scrollIntoView({ block: "center" });
  field.focus();
  return true;
}

/** The card's page, where the field is outside the setup wizard. */
const INTEGRATIONS = "/admin/integrations";

/** Inside the setup wizard, where the app's pages are out of reach until it is finished. */
const inSetup = () => /^\/setup(\/|$)/.test(window.location.pathname);

/**
 * Whether the Application ID field is on the page, kept up to date: the setup wizard shows
 * it only on its Integrations step, which the person may reach while the guide is open.
 */
function useAppIdFieldShown(watch: boolean): boolean {
  const [shown, setShown] = useState(
    () => !!document.getElementById(APP_ID_FIELD_ID),
  );
  useEffect(() => {
    if (!watch) return;
    const check = () => setShown(!!document.getElementById(APP_ID_FIELD_ID));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [watch]);
  return shown;
}

function AppIdStep({ status }: StepProps) {
  const ebt = useEbCopy(status.env);
  const { docked, closeGuide } = useGuide();
  const navigate = useNavigateFn();
  // In the wizard the button can only reach the wizard's own field (AuthGuard sends an
  // unfinished setup back from the app's pages), so it is offered only while that is shown.
  const wizard = inSetup();
  const fieldShown = useAppIdFieldShown(wizard);
  // The search for a field that isn't on the page yet. Leaving the step stops it, unless the
  // step left because its own button closed the sheet: then finding the field is the point.
  const search = useRef<{
    timer?: ReturnType<typeof setInterval>;
    handedOff: boolean;
  }>({ handedOff: false });
  useEffect(() => {
    const current = search.current;
    return () => {
      if (!current.handedOff) clearInterval(current.timer);
    };
  }, []);

  function goToField() {
    const focusOrNavigate = () => {
      if (focusAppIdField() || inSetup()) return;
      // Not on this page (the guide followed the person elsewhere): go to the card first,
      // then look for the field there while the card loads.
      const from = window.location.pathname;
      navigate({ to: INTEGRATIONS });
      let tries = 0;
      clearInterval(search.current.timer);
      const timer = setInterval(() => {
        const here = window.location.pathname;
        // Another page since (the person moved on): the search ends, and focus is theirs.
        const moved = here !== from && !here.endsWith(INTEGRATIONS);
        if (moved || focusAppIdField() || ++tries > 30) clearInterval(timer);
      }, 100);
      search.current.timer = timer;
    };
    if (docked) {
      focusOrNavigate();
      return;
    }
    // The sheet covers the card: close it, then focus the field once the page has settled
    // (the sheet's history entry gone, the page back where it was).
    search.current.handedOff = true;
    closeGuide({ then: focusOrNavigate });
  }

  return (
    <GuideStep
      title={ebt("steps.appId.title")}
      doItems={[ebt("steps.appId.do1"), ebt("steps.appId.do2")]}
      afterDo={
        (!wizard || fieldShown) && (
          <Button
            variant="secondary"
            className="self-start"
            onClick={goToField}
          >
            {ebt("steps.appId.goToField")}
          </Button>
        )
      }
      shots={shotsOf("appId", status.env)}
      doneWhen={
        <DoneWhen text={ebt("steps.appId.done")}>
          <DerivedState
            done={status.done.appId}
            reason={
              status.appId ? ebt("steps.appId.savedNotTested") : undefined
            }
          />
        </DoneWhen>
      }
    />
  );
}

function LinkStep({ status }: StepProps) {
  const ebt = useEbCopy(status.env);
  return (
    <GuideStep
      title={ebt("steps.link.title")}
      intro={<p className="text-text">{ebt("steps.link.why")}</p>}
      doItems={[
        ebt("steps.link.do1"),
        ebt("steps.link.do2"),
        ebt("steps.link.do3"),
      ]}
      afterDo={<p className="text-text">{ebt("steps.link.skip")}</p>}
      shots={shotsOf("link", status.env)}
      doneWhen={<Manual id="link" text={ebt("steps.link.done")} />}
    />
  );
}

function ConnectStep({ status }: StepProps) {
  const ebt = useEbCopy(status.env);
  return (
    <GuideStep
      title={ebt("steps.connect.title")}
      doItems={[
        ebt(
          status.env === "sandbox"
            ? "steps.connect.do1sandbox"
            : "steps.connect.do1",
        ),
        ebt(
          status.env === "sandbox"
            ? "steps.connect.do2sandbox"
            : "steps.connect.do2",
        ),
      ]}
      afterDo={
        // A move to another page: a link, in a button's look. Leaving Integrations closes
        // the guide, at this step, and the card's entry offers to continue.
        <AppLink
          to="/admin/accounts"
          className={`${buttonClass("secondary")} self-start`}
        >
          {ebt("steps.connect.goToAccounts")}
        </AppLink>
      }
      shots={shotsOf("connect", status.env)}
      doneWhen={
        <DoneWhen text={ebt("steps.connect.done")}>
          <DerivedState done={status.done.connect} />
        </DoneWhen>
      }
    />
  );
}
