import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Circle } from "lucide-react";
import { EB_LABELS } from "./ebLabels";
import { GuideScreenshot } from "./GuideScreenshot";
import type { Env, Shot } from "./steps";

/**
 * The guide's copy, with Enable Banking's labels (and the environment's button, and the
 * "open Enable Banking" button's own label) filled into its `{{placeholders}}`.
 */
export function useEbCopy(env: Env) {
  const { t } = useTranslation();
  const vars = {
    ...EB_LABELS,
    envButton:
      env === "sandbox" ? EB_LABELS.envSandbox : EB_LABELS.envProduction,
    openEb: t("settings.ebGuide.openEb"),
  };
  return (key: string, extra: Record<string, unknown> = {}) =>
    t(`settings.ebGuide.${key}`, { ...vars, ...extra });
}

/**
 * An action with the labels it quotes ("Register", "Application ID") set in medium weight, so
 * the words to look for on screen stand out. Labels are always quoted in the copy.
 */
export function withQuotedLabels(text: string): ReactNode {
  return text.split(/("[^"]+")/).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="font-medium">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/** A block's small heading inside a step ("Do this", "Copy from finpanel"). */
export function BlockHeading({ children }: { children: ReactNode }) {
  return <h4 className="text-sm font-medium text-text">{children}</h4>;
}

type Props = {
  title: string;
  /** "You'll need": omitted when nothing is needed. */
  need?: string;
  /** Before "Do this": why the step exists, or the choice it is about. */
  intro?: ReactNode;
  /** One action per item. */
  doItems?: string[];
  /** Right under the actions, e.g. the button the first action names. */
  afterDo?: ReactNode;
  /** The values to take to Enable Banking. */
  copy?: ReactNode;
  /** Shown after the values, e.g. the fallback when finpanel's own pages won't do. */
  extra?: ReactNode;
  shots?: Shot[];
  doneWhen: ReactNode;
};

/**
 * One step of the guide, always in the same order, with empty blocks left out: title, what
 * you'll need, what to do, what to copy, the screenshots, and when it counts as done.
 */
export function GuideStep({
  title,
  need,
  intro,
  doItems,
  afterDo,
  copy,
  extra,
  shots = [],
  doneWhen,
}: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 text-sm"
    >
      <h3 id={headingId} className="text-base font-semibold text-text">
        {title}
      </h3>
      {need && (
        <p className="text-text">
          <span className="font-medium">{t("settings.ebGuide.youNeed")}:</span>{" "}
          {need}
        </p>
      )}
      {intro}
      {doItems && doItems.length > 0 && (
        <div className="flex flex-col gap-2">
          <BlockHeading>{t("settings.ebGuide.doThis")}</BlockHeading>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-text marker:text-text-muted">
            {doItems.map((item) => (
              <li key={item}>{withQuotedLabels(item)}</li>
            ))}
          </ol>
          {afterDo}
        </div>
      )}
      {copy && (
        <div className="flex flex-col gap-3">
          <BlockHeading>{t("settings.ebGuide.copyFrom")}</BlockHeading>
          {copy}
        </div>
      )}
      {extra}
      {shots.map((s) => (
        <GuideScreenshot key={s.file} shot={s} />
      ))}
      {doneWhen}
    </section>
  );
}

/**
 * "Done when": the sentence, then (in Enable Banking's guide) either the person's tick or
 * what finpanel sees.
 */
export function DoneWhen({
  text,
  label,
  children,
}: {
  text: ReactNode;
  /** "Done when" in the guide's own copy; Enable Banking's by default. */
  label?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    // Body-colour text throughout: muted text on this fill falls short of AA.
    <div className="flex flex-col gap-2 rounded-md bg-surface-subtle p-3 text-sm text-text">
      <p>
        <span className="font-medium">
          {label ?? t("settings.ebGuide.doneWhen")}:
        </span>{" "}
        {text}
      </p>
      {children}
    </div>
  );
}

/** The person's own tick, for what only Enable Banking can see. */
export function ManualTick({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4"
      />
      <label htmlFor={id} className="cursor-pointer font-medium">
        {t("settings.ebGuide.iDidThis")}
      </label>
    </div>
  );
}

/** What finpanel sees: done, or not yet and why. */
export function DerivedState({
  done,
  reason,
}: {
  done: boolean;
  reason?: string;
}) {
  const { t } = useTranslation();
  return done ? (
    <p className="flex items-center gap-1.5 font-medium text-success">
      <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
      {t("settings.ebGuide.stateDone")}
    </p>
  ) : (
    <p className="flex items-start gap-1.5">
      <Circle
        aria-hidden="true"
        className="mt-0.5 h-4 w-4 shrink-0 text-text-muted"
      />
      <span>
        <span className="font-medium">{t("settings.ebGuide.stateNotYet")}</span>
        {reason && <>. {reason}</>}
      </span>
    </p>
  );
}
