import type { ReactNode } from "react";

type Tone = "neutral" | "positive" | "negative" | "warning";
type Props = { tone?: Tone; children: ReactNode };

const styles: Record<Tone, string> = {
  // Same trap as Button's secondary: bg-surface-muted is the card colour, so a neutral badge
  // on a card had no fill against its own background. Give it its own ground plus a ring,
  // same fix shape as secondary's border.
  neutral: "bg-surface text-text ring-1 ring-inset ring-text-muted/20",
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
