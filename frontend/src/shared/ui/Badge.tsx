import type { ReactNode } from "react";

type Tone = "neutral" | "positive" | "negative" | "warning";
type Props = { tone?: Tone; children: ReactNode };

const styles: Record<Tone, string> = {
  neutral: "bg-surface-muted text-text",
  positive: "bg-positive/10 text-positive",
  negative: "bg-negative/10 text-negative",
  warning: "bg-warning/10 text-warning",
};

export function Badge({ tone = "neutral", children }: Props) {
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${styles[tone]}`}
    >
      {children}
    </span>
  );
}
