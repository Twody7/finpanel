type StepState = "done" | "skipped" | "current" | "todo";
type Step = { key: string; label: string; state: StepState };
type Props = { steps: Step[] };

const circle: Record<StepState, string> = {
  done: "bg-positive text-white",
  skipped: "bg-surface-muted text-text-muted line-through",
  current: "bg-accent text-white ring-4 ring-accent/25",
  todo: "bg-surface-muted text-text-muted",
};

const label: Record<StepState, string> = {
  done: "text-text",
  skipped: "text-text-muted",
  current: "font-semibold text-text",
  todo: "text-text-muted",
};

/** Horizontal, numbered progress indicator. Labels collapse below the circles on narrow screens. */
export function Stepper({ steps }: Props) {
  return (
    <ol className="flex flex-row items-start">
      {steps.map((s, i) => (
        <li
          key={s.key}
          aria-current={s.state === "current" ? "step" : undefined}
          className="flex flex-1 flex-col items-center gap-2"
        >
          <div className="flex w-full items-center">
            <span
              aria-hidden="true"
              className={`h-px flex-1 ${i === 0 ? "invisible" : "bg-text-muted/30"}`}
            />
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-medium ${circle[s.state]}`}
            >
              {s.state === "done" ? "✓" : i + 1}
            </span>
            <span
              aria-hidden="true"
              className={`h-px flex-1 ${i === steps.length - 1 ? "invisible" : "bg-text-muted/30"}`}
            />
          </div>
          <span
            className={`hidden text-center text-xs sm:block ${label[s.state]}`}
          >
            {s.label}
          </span>
        </li>
      ))}
    </ol>
  );
}
