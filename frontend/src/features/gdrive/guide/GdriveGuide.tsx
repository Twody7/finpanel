import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { useGuide } from "@/app/guide";
import { useLocale } from "@/features/household/useLocale";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
  ExternalGuideLink,
} from "@/features/settings/SettingGuide";
import { Question } from "@/features/settings/ebGuide/EndMatter";
import { GuideScreenshot } from "@/features/settings/ebGuide/GuideScreenshot";
import {
  BlockHeading,
  DoneWhen,
  withQuotedLabels,
} from "@/features/settings/ebGuide/GuideStep";
import { StepList } from "@/features/settings/ebGuide/StepList";
import { DOCS_BASE } from "@/features/settings/ebGuide/steps";
import { displayLocale } from "@/shared/format";
import { Button, buttonClass } from "@/shared/ui/Button";
import { useGdriveStatus } from "../useGdrive";
import { GOOGLE_LABELS, LABELS_CHECKED_ON } from "./googleLabels";
import {
  DRIVE_SHOTS_BASE,
  DRIVE_STEPS,
  driveAltKey,
  isDriveStepId,
  type DriveStepId,
} from "./steps";

/** The card's Client ID field (SettingField's id for `gdrive.client_id`). */
const CLIENT_ID_FIELD = "setting-gdrive.client_id";

const TROUBLESHOOT = ["weekly", "rejected", "apiOff", "lostSecret"] as const;

/** The guide's copy with Google's labels filled in, as they read on Google's pages. */
function useDriveCopy() {
  const { t } = useTranslation();
  return (key: string, extra: Record<string, string | number> = {}) =>
    t(`gdrive.guide.${key}`, { ...GOOGLE_LABELS, ...extra });
}

function focusClientIdField() {
  const field = document.getElementById(CLIENT_ID_FIELD);
  if (!field) return;
  field.scrollIntoView({ block: "center" });
  field.focus();
}

type Props = {
  /** The step asked for; null (or an unknown one) lets the guide pick where to open. */
  stepId: string | null;
  setStep: (step: string) => void;
  /** Where the panel's sticky footer renders (the panel itself is the lazy-loading host's). */
  footerEl: HTMLElement | null;
};

/**
 * The Google Drive guide inside its side panel: the step list, one step at a time, what to do
 * when something goes wrong and the docs link under it, and Back / Next step in the footer.
 * Simpler than Enable Banking's: one flow, and no ticks, since finpanel can't see Google's
 * pages (the card's Connection badge tells the end state).
 */
export function GdriveGuide({ stepId, setStep, footerEl }: Props) {
  const { t, i18n } = useTranslation();
  const g = useDriveCopy();
  const locale = useLocale();
  const { docked, closeGuide } = useGuide();
  const status = useGdriveStatus().data;

  // With nothing asked for: the ID and secret saved but Drive not connected means Google's
  // part is evidently done, so Connect; anything else (or no answer yet), the first step.
  const opening: DriveStepId =
    status?.configured && !status.connected ? "connect" : DRIVE_STEPS[0]!.id;
  const view: DriveStepId = isDriveStepId(stepId) ? stepId : opening;
  // Pinned once, so the step never moves under the person as answers arrive.
  useEffect(() => {
    if (!isDriveStepId(stepId)) setStep(opening);
  }, [stepId, opening, setStep]);

  const index = DRIVE_STEPS.findIndex((s) => s.id === view);
  const step = DRIVE_STEPS[index]!;
  const total = DRIVE_STEPS.length;
  const heading = g("heading", {
    n: index + 1,
    total,
    title: g(`steps.${step.id}.title`),
  });
  const s = (key: string) => g(`steps.${step.id}.${key}`);

  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  // The footer button that changed the step, to keep focus off the page if it is gone.
  const pressed = useRef<HTMLElement | null>(null);
  const shown = useRef(view);
  // On a change of step, never on opening (the panel's close button has focus then).
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    // The new step's top in view after Next step at the bottom of a long one.
    headingRef.current?.scrollIntoView({ block: "nearest" });
    const was = pressed.current;
    pressed.current = null;
    // Back on step 2 is gone on step 1: Next step takes the focus.
    if (was && !was.isConnected) primaryRef.current?.focus();
  }, [view]);

  // Said on a change of step, never on opening (the panel's title is read then).
  const [announcement, setAnnouncement] = useState("");
  const announced = useRef(view);
  useEffect(() => {
    if (announced.current === view) return;
    announced.current = view;
    setAnnouncement(heading);
  }, [view, heading]);

  const press = (e: MouseEvent<HTMLElement>, id: DriveStepId) => {
    pressed.current = e.currentTarget;
    setStep(id);
  };

  const previous = DRIVE_STEPS[index - 1];
  const following = DRIVE_STEPS[index + 1];
  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {previous && (
        <Button variant="secondary" onClick={(e) => press(e, previous.id)}>
          {g("back")}
        </Button>
      )}
      <div className="ml-auto">
        {/* One node from Next step to Done, so the focus stays on it. */}
        <Button
          key="primary"
          ref={primaryRef}
          onClick={(e) => (following ? press(e, following.id) : closeGuide())}
        >
          {following ? g("next") : g("finish")}
        </Button>
      </div>
    </div>
  );

  function goToField() {
    if (docked) {
      // The card is right beside the panel.
      focusClientIdField();
      return;
    }
    // The sheet covers the card: close it (focus goes to the field, not back to the
    // opener), then focus once the page is usable again.
    closeGuide({ returnFocus: false });
    setTimeout(focusClientIdField, 0);
  }

  const month = new Intl.DateTimeFormat(displayLocale(i18n.language, locale), {
    month: "long",
    year: "numeric",
  }).format(new Date(`${LABELS_CHECKED_ON}-01T12:00:00`));

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-text-muted">{g("intro")}</p>
      <StepList
        steps={DRIVE_STEPS}
        current={view}
        collapsible={!docked}
        onGo={setStep}
        copy="gdrive.guide"
      />
      {!docked && <p className="text-xs text-text-muted">{g("phoneTip")}</p>}
      <section
        aria-labelledby={headingId}
        className="flex flex-col gap-4 text-sm"
      >
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold text-text"
        >
          {heading}
        </h3>
        {step.url && (
          <a
            href={step.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonClass("secondary")} self-start`}
          >
            {s("open")}
            <ExternalLink aria-hidden="true" className="h-4 w-4" />{" "}
            <span className="sr-only">{t("common.newTab")}</span>
          </a>
        )}
        {step.why && <p className="text-text">{withQuotedLabels(s("why"))}</p>}
        <div className="flex flex-col gap-2">
          <BlockHeading>{g("doThis")}</BlockHeading>
          {/* An email address or a long label must never widen the panel. */}
          <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-text marker:text-text-muted [overflow-wrap:anywhere]">
            {Array.from({ length: step.doCount }, (_, i) => (
              <li key={i}>{withQuotedLabels(s(`do${i + 1}`))}</li>
            ))}
          </ol>
          {step.goToField && (
            <Button
              variant="secondary"
              className="self-start"
              onClick={goToField}
            >
              {s("goToField")}
            </Button>
          )}
        </div>
        {step.shots.map((shot) => (
          <GuideScreenshot
            key={shot.file}
            shot={shot}
            base={DRIVE_SHOTS_BASE}
            alt={t(driveAltKey(shot))}
            missingText={g("shotMissing")}
            pending={shot.capturedOn === null}
          />
        ))}
        <DoneWhen label={g("doneWhen")} text={withQuotedLabels(s("done"))} />
        {step.after && <p className="text-text">{s("after")}</p>}
      </section>
      <details className={DISCLOSURE}>
        <summary className={DISCLOSURE_SUMMARY}>
          <DisclosureChevron />
          {g("troubleshoot.title")}
        </summary>
        <div
          className={`${DISCLOSURE_BODY} flex flex-col gap-5 text-sm text-text`}
        >
          {TROUBLESHOOT.map((key) => (
            <Question key={key} q={g(`troubleshoot.${key}.q`)}>
              <p>{withQuotedLabels(g(`troubleshoot.${key}.a`))}</p>
            </Question>
          ))}
        </div>
      </details>
      <div className="flex flex-col gap-2 text-xs text-text-muted">
        <ExternalGuideLink href={`${DOCS_BASE}google-drive.md`}>
          {g("onGithub")}
        </ExternalGuideLink>
        <p>{g("checkedOn", { month })}</p>
      </div>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {footerEl && createPortal(footer, footerEl)}
    </div>
  );
}
