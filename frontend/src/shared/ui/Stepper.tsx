import { useTranslation } from "react-i18next";

type StepState = "done" | "skipped" | "current" | "todo";
type Step = {
  key: string;
  label: string;
  state: StepState;
  /** Whether the step can be revisited by clicking it (needs `onSelect`). */
  selectable?: boolean;
};
type Props = { steps: Step[]; onSelect?: (key: string) => void };

const circle: Record<StepState, string> = {
  done: "bg-positive text-on-positive",
  // Dashed outline plus a "Skipped" caption: a struck-through number read as a rendering glitch.
  skipped:
    "border border-dashed border-text-muted/60 bg-transparent text-text-muted",
  current: "bg-accent text-on-accent ring-4 ring-accent/25",
  todo: "bg-surface-muted text-text-muted",
};

const label: Record<StepState, string> = {
  done: "text-text",
  skipped: "text-text-muted",
  current: "font-semibold text-text",
  todo: "text-text-muted",
};

/** Horizontal, numbered progress indicator. Labels collapse below the circles on narrow screens. */
export function Stepper({ steps, onSelect }: Props) {
  const { t } = useTranslation();
  return (
    <ol className="flex flex-row items-start">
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
              className={`group flex w-full flex-col items-center gap-2 focus-visible:outline-none ${clickable ? "cursor-pointer" : ""}`}
            >
              <div className="flex w-full items-center">
                {/* The connector into the current step is tinted so progress reads at a glance. */}
                <span
                  aria-hidden="true"
                  className={`h-px flex-1 ${i === 0 ? "invisible" : s.state === "current" ? "bg-accent/40" : "bg-text-muted/30"}`}
                />
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-medium ${circle[s.state]} ${clickable ? "group-hover:ring-2 group-hover:ring-accent/40 group-focus-visible:ring-2 group-focus-visible:ring-accent/60" : ""}`}
                >
                  {s.state === "done" ? "✓" : i + 1}
                </span>
                <span
                  aria-hidden="true"
                  className={`h-px flex-1 ${i === steps.length - 1 ? "invisible" : steps[i + 1]?.state === "current" ? "bg-accent/40" : "bg-text-muted/30"}`}
                />
              </div>
              {/* Labels collapse on narrow screens, except the current step's, which stays. */}
              <span
                className={`text-center text-xs ${s.state === "current" ? "block" : "hidden sm:block"} ${label[s.state]}`}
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
