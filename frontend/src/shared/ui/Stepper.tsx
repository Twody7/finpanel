import { useTranslation } from "react-i18next";

type StepState = "done" | "skipped" | "current" | "todo";
type Step = {
  key: string;
  label: string;
  state: StepState;
  /** Whether the step can be revisited by clicking it (needs `onSelect`). */
  selectable?: boolean;
};
type Props = {
  steps: Step[];
  onSelect?: (key: string) => void;
  /** Names the <ol> for screen readers, e.g. "Setup progress". */
  label?: string;
};

// Done is green (the kit's completed-step colour), current is the one blue, the rest stay
// quiet. Done is a tint with a green check rather than a solid fill: no fill green carries a
// readable mark in both themes.
const circle: Record<StepState, string> = {
  done: "bg-success/15 text-success ring-1 ring-inset ring-success/40",
  // Dashed outline plus a "Skipped" caption: a struck-through number read as a rendering glitch.
  skipped: "border border-dashed border-input bg-surface text-text-muted",
  current: "bg-primary text-on-primary ring-4 ring-primary/20",
  todo: "bg-surface text-text-muted ring-1 ring-inset ring-border-strong",
};

const labelTone: Record<StepState, string> = {
  done: "text-text",
  skipped: "text-text-muted",
  current: "font-semibold text-text",
  todo: "text-text-muted",
};

/**
 * Horizontal, numbered progress indicator. Below `sm` the circles are hidden entirely — six
 * anonymous dots on a phone say nothing — and the host's "Step 3 of 6 — Categories" line
 * carries the progress instead.
 */
export function Stepper({ steps, onSelect, label }: Props) {
  const { t } = useTranslation();
  return (
    <ol aria-label={label} className="hidden flex-row items-start sm:flex">
      {steps.map((s, i) => {
        const clickable = !!onSelect && !!s.selectable;
        // A visited step is a button so the user can go back to it; the rest are inert.
        const Tag = clickable ? "button" : "div";
        return (
          <li
            key={s.key}
            aria-current={s.state === "current" ? "step" : undefined}
            className="flex flex-1 flex-col items-center gap-2"
          >
            <Tag
              {...(clickable
                ? {
                    type: "button" as const,
                    onClick: () => onSelect(s.key),
                    title: t("common.goToStep", { step: s.label }),
                    "aria-label": t("common.goToStep", { step: s.label }),
                  }
                : {})}
              className={`group flex w-full flex-col items-center gap-2 rounded-md ${clickable ? "cursor-pointer" : ""}`}
            >
              <div className="flex w-full items-center">
                {/* The connector into the current step is tinted so progress reads at a glance. */}
                <span
                  aria-hidden="true"
                  className={`h-px flex-1 ${i === 0 ? "invisible" : s.state === "current" ? "bg-primary/50" : "bg-border-strong"}`}
                />
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums ${circle[s.state]} ${clickable ? "transition-shadow group-hover:ring-2 group-hover:ring-primary/40" : ""}`}
                >
                  {s.state === "done" ? "✓" : i + 1}
                </span>
                <span
                  aria-hidden="true"
                  className={`h-px flex-1 ${i === steps.length - 1 ? "invisible" : steps[i + 1]?.state === "current" ? "bg-primary/50" : "bg-border-strong"}`}
                />
              </div>
              <span
                className={`block text-center text-xs ${labelTone[s.state]}`}
              >
                {s.label}
                {s.state === "skipped" && (
                  <span className="block italic">{t("common.skipped")}</span>
                )}
              </span>
            </Tag>
          </li>
        );
      })}
    </ol>
  );
}
