import type { ReactNode } from "react";

type Props = {
  icon?: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
  /** Heading level for the title; a page with no other heading passes "h1". */
  titleAs?: "h1" | "h2" | "h3";
};

export function EmptyState({
  icon,
  title,
  body,
  action,
  titleAs: Title = "h2",
}: Props) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg bg-surface-muted p-10 text-center">
      {icon && <div className="text-text-muted">{icon}</div>}
      <Title className="text-base font-semibold">{title}</Title>
      {body && <p className="max-w-sm text-sm text-text-muted">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
