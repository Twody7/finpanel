import type { ReactNode, Ref } from "react";

type Props = {
  icon?: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
  /** `data-*` attributes for the action's wrapper (the guided tours' hooks). */
  actionProps?: Record<`data-${string}`, string>;
  /** Heading level for the title; a page with no other heading passes "h1". */
  titleAs?: "h1" | "h2" | "h3";
  /** "card" stands alone on a page; "inline" sits inside a card that already has a border. */
  variant?: "card" | "inline";
  /** Makes the title focusable from script, for a page that moves focus to what happened. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** Extra classes for the body line, e.g. `tabular-nums` for a countdown. */
  bodyClassName?: string;
};

/** Nothing to show yet, or something stopped: say so plainly and offer one next step. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  actionProps,
  titleAs: Title = "h2",
  variant = "card",
  titleRef,
  bodyClassName = "",
}: Props) {
  return (
    <div
      className={`flex flex-col items-center gap-2 text-center ${
        variant === "card"
          ? "rounded-lg border border-border bg-surface px-6 py-12"
          : "px-4 py-8"
      }`}
    >
      {icon && (
        <div
          aria-hidden="true"
          className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-primary-subtle text-primary-subtle-text [&>svg]:h-6 [&>svg]:w-6"
        >
          {icon}
        </div>
      )}
      <Title
        ref={titleRef}
        tabIndex={titleRef ? -1 : undefined}
        className="text-base font-semibold text-text"
      >
        {title}
      </Title>
      {body && (
        <p className={`max-w-md text-sm text-text-muted ${bodyClassName}`}>
          {body}
        </p>
      )}
      {action && (
        <div className="mt-3" {...actionProps}>
          {action}
        </div>
      )}
    </div>
  );
}
