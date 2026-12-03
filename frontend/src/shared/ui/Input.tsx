import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { CONTROL, Field } from "./field";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: ReactNode;
  /** For an input in a table cell, where the column header already names it. */
  hideLabel?: boolean;
  /** A control inside the input's right edge (the password eye), positioned absolute
   *  against a box holding only the input, so the label and hint never shift it. */
  endAdornment?: ReactNode;
  /** Ids of more text that describes the input (a line under the field), read after its own
   *  error or hint. */
  describedBy?: string;
};

export const Input = forwardRef<HTMLInputElement, Props>(function Input(
  {
    label,
    error,
    hint,
    hideLabel,
    endAdornment,
    describedBy,
    id,
    className = "",
    ...rest
  },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-err`;
  const input = (
    <input
      ref={ref}
      id={inputId}
      // Without a visible label the accessible name has to come from somewhere; in a table
      // cell the column header carries the meaning for sighted users only.
      aria-label={hideLabel ? label : undefined}
      aria-invalid={!!error}
      // The hint used to have no id and was referenced by nothing, so every constraint
      // written as a hint was announced to nobody.
      aria-describedby={
        [error ? errorId : hint ? hintId : undefined, describedBy]
          .filter(Boolean)
          .join(" ") || undefined
      }
      className={`${CONTROL} ${className}`}
      {...rest}
    />
  );
  return (
    <Field
      id={inputId}
      label={label}
      hideLabel={hideLabel}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      {endAdornment ? (
        <div className="relative">
          {input}
          {endAdornment}
        </div>
      ) : (
        input
      )}
    </Field>
  );
});
