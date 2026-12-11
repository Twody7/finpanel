import type { ReactNode } from "react";

/**
 * The top of every page: its name as the page's only <h1>, an optional line of context (the
 * period, what the page is for when that is not obvious), and the page's actions on the
 * right. Keeps every page starting at the same height with the same rhythm.
 */
export function PageHeader({
  title,
  titleId,
  description,
  actions,
}: {
  title: string;
  /** Makes the heading a focus target (`tabIndex=-1`) a page can send focus to. */
  titleId?: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-3 gap-y-3 sm:gap-x-6">
      <div className="flex min-w-0 flex-col gap-1">
        <h1
          id={titleId}
          tabIndex={titleId ? -1 : undefined}
          className="text-2xl font-semibold tracking-tight text-text"
        >
          {title}
        </h1>
        {description && (
          <div className="text-sm text-text-muted">{description}</div>
        )}
      </div>
      {actions && (
        // Capped at the header's width, so a wide control (a period frame that scrolls
        // inside itself) can't push the page sideways on a phone. Hidden when its actions
        // render nothing (a Show me around not offered), so a wrapped header gains no gap.
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 empty:hidden">
          {actions}
        </div>
      )}
    </header>
  );
}

/** The content column every page sits in, centred beside the rail and capped at 2240px (a
 *  product-owner choice over the kit's ~1440px, for large displays). Prose and form fields
 *  keep their own measures inside it. */
export const PAGE =
  "mx-auto flex w-full max-w-content flex-col gap-6 px-4 py-6 md:px-6 md:py-8 2xl:px-8";
