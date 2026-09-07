type StepState = "done" | "skipped" | "current" | "todo";
type Step = { key: string; label: string; state: StepState };
type Props = { steps: Step[] };

const dot: Record<StepState, string> = {
  done: "bg-positive text-white",
  skipped: "bg-text-muted/40 text-text",
  current: "bg-accent text-white",
  todo: "bg-surface-muted text-text-muted",
};

export function Stepper({ steps }: Props) {
  return (
    <ol className="flex flex-col gap-3">
      {steps.map((s) => (
        <li key={s.key} className="flex items-center gap-3">
          <span
            className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${dot[s.state]}`}
          >
            {s.state === "done" ? "✓" : ""}
          </span>
          <span
            className={
              s.state === "current" ? "font-semibold" : "text-text-muted"
            }
          >
            {s.label}
          </span>
        </li>
      ))}
    </ol>
  );
}
