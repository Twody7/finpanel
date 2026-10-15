import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { useGuide } from "@/app/guide";
import { Button } from "@/shared/ui/Button";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Colophon, Finished, Troubleshoot } from "./EndMatter";
import { useEbCopy } from "./GuideStep";
import { OpenEbButton } from "./OpenEbButton";
import { StepContent } from "./StepContent";
import { FINISHED, TROUBLESHOOT, type StepDef, type StepId } from "./steps";
import { progressActions } from "./useEbGuideProgress";
import { useEbGuideStatus } from "./useEbGuideStatus";

/** Steps 4 to 8 start with the button to Enable Banking; step 3 has it under its actions. */
const OPEN_EB_ON_TOP: StepId[] = [
  "key",
  "details",
  "certificate",
  "appId",
  "link",
];

const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

type Props = {
  /** The step asked for: a step id, "troubleshoot", "finished", or null to resume. */
  stepId: string | null;
  setStep: (step: string) => void;
  /** Where the panel's sticky footer renders (the panel itself is the lazy-loading host's). */
  footerEl: HTMLElement | null;
};

/**
 * The Enable Banking guide inside its side panel: the step list, one step at a time, the
 * troubleshooting and docs under it, and the Back / next buttons in the panel's footer.
 */
export function EbGuide({ stepId, setStep, footerEl }: Props) {
  const { t } = useTranslation();
  const status = useEbGuideStatus();
  const { docked, closeGuide } = useGuide();
  const ebt = useEbCopy(status.env);
  const { steps, done } = status;

  const inEnv = (id: string | null): id is StepId =>
    !!id && steps.some((s) => s.id === id);
  const resume = status.resume;
  const view: StepId | typeof FINISHED =
    stepId === FINISHED
      ? FINISHED
      : inEnv(stepId)
        ? stepId
        : resume === FINISHED
          ? FINISHED
          : (resume as StepId);
  // With nothing to resume from yet, the first step not done may still move: wait for it.
  const waiting =
    stepId === null && !status.progress.current && !status.settled;

  // Pin where the guide opened, so the step doesn't change under the person as answers arrive.
  useEffect(() => {
    if (stepId === null && !waiting) setStep(resume);
  }, [stepId, waiting, resume, setStep]);

  const go = (id: string) => {
    setStep(id);
    progressActions.setCurrent(id);
  };

  const [troubleOpen, setTroubleOpen] = useState(stepId === TROUBLESHOOT);
  const troubleRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (stepId !== TROUBLESHOOT) return;
    setTroubleOpen(true);
    troubleRef.current?.scrollIntoView({ block: "start" });
  }, [stepId]);

  const index = steps.findIndex((s) => s.id === view);
  const def: StepDef | undefined = steps[index];
  const total = steps.length;
  const title =
    view === FINISHED ? ebt("finished.title") : ebt(`steps.${view}.title`);

  // Said once per change of step, never on opening (the panel's title is read then).
  const [announcement, setAnnouncement] = useState("");
  const announced = useRef(view);
  useEffect(() => {
    if (announced.current === view) return;
    announced.current = view;
    setAnnouncement(
      view === FINISHED
        ? title
        : t("settings.ebGuide.announce", { n: index + 1, total, title }),
    );
  }, [view, index, total, title, t]);

  const next = () => {
    const following = steps[index + 1];
    if (following) go(following.id);
  };
  const finish = () => {
    progressActions.finish(today());
    setStep(FINISHED);
  };
  const tickAndNext = (id: StepId) => {
    if (id === "certificate")
      progressActions.setTicked(
        id,
        true,
        status.certificate.data?.fingerprint ?? null,
      );
    else progressActions.setTicked(id, true);
    next();
  };

  let primary: { label: string; onClick: () => void; secondary?: boolean };
  if (view === FINISHED)
    primary = { label: ebt("finished.close"), onClick: () => closeGuide() };
  else if (index === total - 1)
    primary = { label: ebt("finish"), onClick: finish };
  else if (def?.done === "manual")
    primary = { label: ebt("doneNext"), onClick: () => tickAndNext(view) };
  else if (def?.done === "certificate")
    primary = status.certificate.data
      ? { label: ebt("doneNext"), onClick: () => tickAndNext(view) }
      : {
          label: ebt("next"),
          onClick: next,
          // "Generate key pair" is the step's one primary while there is no key.
          secondary:
            status.certificate.data === null && !status.certificate.isError,
        };
  else primary = { label: ebt("next"), onClick: next };

  const back =
    view === FINISHED
      ? steps.at(-1)!.id
      : index > 0
        ? steps[index - 1]!.id
        : null;
  const autoTick = view !== FINISHED && def?.done === "derived" && !done[view];

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {back && (
        <Button variant="secondary" onClick={() => go(back)}>
          {ebt("back")}
        </Button>
      )}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
        {autoTick && (
          <span className="text-xs text-text-muted">{ebt("autoTick")}</span>
        )}
        <Button
          variant={primary.secondary ? "secondary" : "primary"}
          onClick={primary.onClick}
          disabled={waiting}
        >
          {primary.label}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <StepList
        steps={steps}
        current={view === FINISHED ? null : view}
        done={done}
        collapsible={!docked}
        onGo={go}
      />
      {!docked && <p className="text-xs text-text-muted">{ebt("phoneTip")}</p>}
      {waiting ? (
        <div role="status" className="flex flex-col gap-3">
          <span className="sr-only">{ebt("loading")}</span>
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      ) : view === FINISHED ? (
        <Finished status={status} />
      ) : (
        <>
          {OPEN_EB_ON_TOP.includes(view) && <OpenEbButton />}
          <StepContent id={view} status={status} />
        </>
      )}
      <Troubleshoot
        ref={troubleRef}
        status={status}
        open={troubleOpen}
        onToggle={setTroubleOpen}
      />
      <Colophon status={status} />
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {footerEl && createPortal(footer, footerEl)}
    </div>
  );
}

const DOT =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums";

/**
 * Every step, one 40px row each, any of them a click away. On a phone it folds into one line
 * ("Step 4 of 9 · Show all steps") that opens it.
 */
function StepList({
  steps,
  current,
  done,
  collapsible,
  onGo,
}: {
  steps: StepDef[];
  current: StepId | null;
  done: Record<StepId, boolean>;
  collapsible: boolean;
  onGo: (id: StepId) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const n = current ? steps.findIndex((s) => s.id === current) + 1 : null;
  const showList = !collapsible || expanded;

  return (
    <div className="flex flex-col gap-2">
      {collapsible && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
        >
          {n
            ? `${t("settings.ebGuide.stepOf", { n, total: steps.length })} · `
            : ""}
          {t(
            expanded ? "settings.ebGuide.hideAll" : "settings.ebGuide.showAll",
          )}
        </Button>
      )}
      {showList && (
        <ol
          aria-label={t("settings.ebGuide.stepList")}
          className="flex flex-col"
        >
          {steps.map((s, i) => {
            const isCurrent = s.id === current;
            const state = done[s.id] ? "done" : isCurrent ? "current" : "todo";
            return (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => {
                    onGo(s.id);
                    if (collapsible) setExpanded(false);
                  }}
                  className={`relative flex h-10 w-full items-center gap-3 rounded-md pl-3 pr-2 text-left text-sm hover:bg-surface-subtle ${isCurrent ? "font-semibold text-text" : "text-text"}`}
                >
                  {/* The current row: an inset bar as well as the filled disc, never colour alone. */}
                  {isCurrent && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-1.5 left-0 w-1 rounded-full bg-primary"
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className={`${DOT} ${
                      state === "done"
                        ? "bg-success/15 text-success ring-1 ring-inset ring-success/40"
                        : state === "current"
                          ? "bg-primary text-on-primary"
                          : "bg-surface text-text-muted ring-1 ring-inset ring-border-strong"
                    }`}
                  >
                    {state === "done" ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      i + 1
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="sr-only">{i + 1}. </span>
                    {t(`settings.ebGuide.steps.${s.id}.title`)}
                    {done[s.id] && (
                      <span className="sr-only">
                        {" "}
                        ({t("settings.ebGuide.stateDone")})
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
