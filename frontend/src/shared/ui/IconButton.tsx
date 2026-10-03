import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Required: an icon alone names nothing, so this becomes the accessible name. */
  label: string;
  icon: ReactNode;
  size?: "sm" | "md";
};

/** A square, low-emphasis button holding only an icon (close, menu, row actions). */
export const IconButton = forwardRef<HTMLButtonElement, Props>(
  function IconButton(
    { label, icon, size = "md", type = "button", className = "", ...rest },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-subtle hover:text-text disabled:cursor-not-allowed disabled:opacity-55 ${
          size === "md" ? "h-10 w-10" : "h-8 w-8"
        } ${className}`}
        {...rest}
      >
        {icon}
      </button>
    );
  },
);
