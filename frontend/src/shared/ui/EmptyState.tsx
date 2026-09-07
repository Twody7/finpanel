import type { ReactNode } from "react";

type Props = {
  icon?: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
};

export function EmptyState({ icon, title, body, action }: Props) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg bg-surface-muted p-10 text-center">
      {icon && <div className="text-text-muted">{icon}</div>}
      <h2 className="text-base font-semibold">{title}</h2>
      {body && <p className="max-w-sm text-sm text-text-muted">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
