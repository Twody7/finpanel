import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  loading?: boolean;
};

const styles = {
  primary: "bg-accent text-on-accent hover:opacity-90",
  secondary: "bg-surface-muted text-text hover:opacity-90",
  danger: "bg-negative text-on-negative hover:opacity-90",
  ghost:
    "bg-transparent text-text border border-text-muted/30 hover:bg-surface-muted",
};

export function Button({
  // Buttons submit forms by default in HTML; almost none of ours should, so opt in explicitly.
  type = "button",
  variant = "primary",
  loading,
  className = "",
  children,
  disabled,
  ...rest
}: Props) {
  return (
    <button
      type={type}
      className={`rounded px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50 ${styles[variant]} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading}
      {...rest}
    >
      <span className="flex items-center justify-center gap-2">
        {loading && <Spinner />}
        {children}
      </span>
    </button>
  );
}

/** Hand-written so loading doesn't pull in an icon dependency; aria-hidden because `aria-busy`
 * on the button already conveys the state to assistive tech. */
function Spinner() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 animate-spin"
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z"
      />
    </svg>
  );
}
