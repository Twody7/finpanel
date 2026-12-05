import type { ElementType, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { IconTile } from "./IconTile";

/**
 * The one card look: white surface, 1px border, 14px radius, no shadow (Brand Kit v2 is
 * border-led). Exported as a class for the few containers that must stay a specific element
 * (a <section aria-labelledby>, a <form>). Never nest a card inside a card; divide a card
 * with a rule or whitespace instead.
 */
export const CARD = "rounded-lg border border-border bg-surface";
export const CARD_PADDING = "p-4 sm:p-5";

export function Card({
  as: Tag = "div",
  className = "",
  padded = true,
  children,
  ...rest
}: {
  as?: ElementType;
  className?: string;
  /** Off for a card whose content runs edge to edge (a table, a divided list). */
  padded?: boolean;
  children: ReactNode;
} & Record<string, unknown>) {
  return (
    <Tag
      className={`${CARD} ${padded ? CARD_PADDING : ""} ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
}

// Written out whole: Tailwind only generates classes it finds as literal text.
const COLUMNS = {
  xl: {
    2: "xl:grid-cols-2",
    3: "xl:grid-cols-3",
    "3:2": "xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
    "2:3": "xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
  },
  "2xl": {
    2: "2xl:grid-cols-2",
    3: "2xl:grid-cols-3",
    "3:2": "2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
    "2:3": "2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
  },
} as const;

/**
 * Cards side by side: the one rule for a row of cards. They stretch to the tallest in the
 * row (never items-start), so edges and footers line up; on a narrow screen they stack, each
 * at its own height. A card wrapped in a div takes h-full to follow. "3:2" is a wide and a
 * narrow column, "2:3" a narrow and a wide one; a cell holding a stack of cards is
 * `flex min-w-0 flex-col gap-6` with `flex-1` on its last card, so the stack ends level with
 * its neighbour.
 */
export function CardRow({
  cols = 2,
  from = "xl",
  className = "",
  children,
}: {
  cols?: 2 | 3 | "3:2" | "2:3";
  from?: keyof typeof COLUMNS;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`grid grid-cols-1 gap-6 ${COLUMNS[from][cols]} ${className}`}
    >
      {children}
    </div>
  );
}

/** A section's title row: heading, an optional one-line description, actions on the right. */
export function SectionHeader({
  title,
  titleId,
  icon,
  description,
  actions,
  as: Heading = "h2",
  headingTabIndex,
  className = "",
}: {
  title: ReactNode;
  titleId?: string;
  /** The icon of the page the section's data comes from, in a tile before the title. */
  icon?: LucideIcon;
  /** -1 when something moves focus to the heading after an action (it stays out of the tab order). */
  headingTabIndex?: -1;
  description?: ReactNode;
  actions?: ReactNode;
  as?: "h2" | "h3";
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {icon && <IconTile icon={icon} />}
        <div className="flex min-w-0 flex-col gap-0.5">
          <Heading
            id={titleId}
            tabIndex={headingTabIndex}
            className="text-base font-semibold text-text"
          >
            {title}
          </Heading>
          {description && (
            <p className="text-sm text-text-muted">{description}</p>
          )}
        </div>
      </div>
      {/* Never wider than the row: on a line of their own (a phone), the buttons wrap
          rather than push the page sideways. Beside the title they never need to shrink:
          the row breaks before that. */}
      {actions && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}
