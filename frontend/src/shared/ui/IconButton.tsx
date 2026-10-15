import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Required: an icon alone names nothing, so this becomes the accessible name. */
  label: string;
  icon: ReactNode;
  size?: "sm" | "md";
  /** `ghost` (the default) for chrome such as close or a disclosure; `secondary` where the
   *  button stands beside bordered buttons and must read as one of them (a row's settings). */
  variant?: IconButtonVariant;
};

type IconButtonVariant = "ghost" | "secondary";

const variants: Record<IconButtonVariant, string> = {
  ghost: "text-text-muted hover:bg-surface-subtle hover:text-text",
  // The secondary Button's look (Button.tsx), so it matches the buttons it sits beside.
  secondary:
    "border border-border-strong bg-surface text-text hover:border-input hover:bg-surface-subtle",
};

/** The icon button's look, for an icon-only link (a web search that opens in a new tab). */
export function iconButtonClass(
  size: "sm" | "md" = "md",
  variant: IconButtonVariant = "ghost",
) {
  return `inline-flex shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
    variants[variant]
  } ${size === "md" ? "h-10 w-10" : "h-8 w-8"}`;
}

/** A square, low-emphasis button holding only an icon (close, menu, row actions). */
export const IconButton = forwardRef<HTMLButtonElement, Props>(
  function IconButton(
    {
      label,
      icon,
      size = "md",
      variant = "ghost",
      type = "button",
      className = "",
      ...rest
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={label}
        className={`${iconButtonClass(size, variant)} ${className}`}
        {...rest}
      >
        {icon}
      </button>
    );
  },
);
