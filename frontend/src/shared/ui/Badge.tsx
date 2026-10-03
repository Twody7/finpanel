import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";
type Props = { tone?: BadgeTone; icon?: ReactNode; children: ReactNode };

// The tint and its outline carry the tone; the text stays in the body colour because no
// tone colour clears 4.5:1 on its own tint in both themes. The words carry the meaning.
const styles: Record<BadgeTone, string> = {
  neutral: "bg-surface-subtle ring-border-strong",
  info: "bg-info/10 ring-info/30",
  success: "bg-success/10 ring-success/40",
  warning: "bg-warning/10 ring-warning/40",
  danger: "bg-danger/10 ring-danger/30",
};

export function Badge({ tone = "neutral", icon, children }: Props) {
  return (
    <span
      className={`inline-flex w-fit items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium text-text ring-1 ring-inset ${styles[tone]}`}
    >
      {icon}
      {children}
    </span>
  );
}
