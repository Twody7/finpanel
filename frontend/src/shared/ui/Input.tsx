import { forwardRef, useId, type InputHTMLAttributes } from "react";
import { CONTROL, Field } from "./field";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: string;
  /** For an input in a table cell, where the column header already names it. */
  hideLabel?: boolean;
};

export const Input = forwardRef<HTMLInputElement, Props>(function Input(
  { label, error, hint, hideLabel, id, className = "", ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-err`;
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
      <input
        ref={ref}
        id={inputId}
        // Without a visible label the accessible name has to come from somewhere; in a table
        // cell the column header carries the meaning for sighted users only.
        aria-label={hideLabel ? label : undefined}
        aria-invalid={!!error}
        // The hint used to have no id and was referenced by nothing, so every constraint
        // written as a hint was announced to nobody.
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        className={`${CONTROL} ${className}`}
        {...rest}
      />
    </Field>
  );
});
