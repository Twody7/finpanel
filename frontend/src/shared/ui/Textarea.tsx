import { forwardRef, useId, type TextareaHTMLAttributes } from "react";
import { CONTROL, Field } from "./field";

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: string;
  error?: string;
  hint?: string;
  hideLabel?: boolean;
};

export const Textarea = forwardRef<HTMLTextAreaElement, Props>(
  function Textarea(
    { label, error, hint, hideLabel, id, className = "", ...rest },
    ref,
  ) {
    const auto = useId();
    const textareaId = id ?? auto;
    const hintId = `${textareaId}-hint`;
    const errorId = `${textareaId}-err`;
    return (
      <Field
        id={textareaId}
        label={label}
        hideLabel={hideLabel}
        hint={hint}
        hintId={hintId}
        error={error}
        errorId={errorId}
      >
        <textarea
          ref={ref}
          id={textareaId}
          aria-label={hideLabel ? label : undefined}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : hint ? hintId : undefined}
          className={`${CONTROL} py-2 ${className}`}
          {...rest}
        />
      </Field>
    );
  },
);
