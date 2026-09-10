import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  loading?: boolean;
};

const styles = {
  primary: "bg-accent text-white hover:opacity-90",
  secondary: "bg-surface-muted text-text hover:opacity-90",
  danger: "bg-negative text-white hover:opacity-90",
  ghost:
    "bg-transparent text-text border border-text-muted/30 hover:bg-surface-muted",
};

export function Button({
  variant = "primary",
  loading,
  className = "",
  children,
  disabled,
  ...rest
}: Props) {
  return (
    <button
      className={`rounded px-3 py-2 text-sm font-medium disabled:opacity-50 ${styles[variant]} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading}
      {...rest}
    >
      {children}
    </button>
  );
}
