import type { ReactNode } from "react";
import { AlertCircle } from "lucide-react";

/**
 * The look every text-like control shares (input, select, textarea, the category picker's
 * trigger): 40px tall, the 3:1 `input` outline, a primary border on focus, red when invalid.
 */
export const CONTROL =
  "min-h-10 rounded-md border border-input bg-surface px-3 text-sm text-text placeholder:text-text-muted transition-colors hover:border-text-muted focus-visible:border-primary disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-muted aria-[invalid=true]:border-danger";

/** Label above, then the control, then a hint or an error; ids are wired by the caller. */
export function Field({
  id,
  label,
  hideLabel,
  hint,
  hintId,
  error,
  errorId,
  children,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  /** Text, or text with a figure that Hide amounts blurs or a link. */
  hint?: ReactNode;
  hintId: string;
  error?: string;
  errorId: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {!hideLabel && (
        <label htmlFor={id} className="text-sm font-medium text-text">
          {label}
        </label>
      )}
      {children}
      {hint && !error && (
        <p id={hintId} className="text-xs text-text-muted">
          {hint}
        </p>
      )}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

/** An error under a field: an icon as well as the colour, so it never relies on red alone. */
export function FieldError({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role="alert"
      className="flex items-start gap-1.5 text-xs text-danger"
    >
      <AlertCircle aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
      {children}
    </p>
  );
}
