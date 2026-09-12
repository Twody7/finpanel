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
      {children}
    </button>
  );
}
