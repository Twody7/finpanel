import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";

export type AlertTone = "info" | "success" | "warning" | "danger";

const tones: Record<
  AlertTone,
  { box: string; icon: string; Icon: typeof Info }
> = {
  info: { box: "border-info/30 bg-info/[0.06]", icon: "text-info", Icon: Info },
  success: {
    box: "border-success/40 bg-success/[0.07]",
    icon: "text-success",
    Icon: CheckCircle2,
  },
  warning: {
    box: "border-warning/40 bg-warning/[0.08]",
    icon: "text-warning",
    Icon: AlertTriangle,
  },
  danger: {
    box: "border-danger/30 bg-danger/[0.06]",
    icon: "text-danger",
    Icon: AlertCircle,
  },
};

/**
 * An inline notice about the state of the system: a sync that failed, a consent about to
 * lapse, an upload that was rejected. The icon and outline carry the tone, the text stays in
 * the body colour so it reads in both themes. Use a toast instead to confirm something the
 * person just did; use danger only for errors, never for a calm warning.
 */
export function Alert({
  tone = "info",
  title,
  children,
  action,
  role,
  id,
  className = "",
}: {
  tone?: AlertTone;
  title?: string;
  children?: ReactNode;
  /** At most one follow-up: a link or a small button (or, for a question, its answers). */
  action?: ReactNode;
  /** "alert" for an error that just happened; "status" for one that appeared on its own. */
  role?: "alert" | "status";
  /** For a control's aria-describedby, so it carries the message with it. */
  id?: string;
  className?: string;
}) {
  const { box, icon, Icon } = tones[tone];
  return (
    <div
      id={id}
      role={role}
      className={`flex items-start gap-3 rounded-md border p-3 text-sm text-text ${box} ${className}`}
    >
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${icon}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className="text-text">{children}</div>}
        {action && <div className="mt-1">{action}</div>}
      </div>
    </div>
  );
}
