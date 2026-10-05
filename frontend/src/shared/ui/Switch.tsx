import { useId } from "react";

type Props = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  /** For a switch in a table cell, where the column header already names it. */
  hideLabel?: boolean;
};

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  hideLabel,
}: Props) {
  const labelId = useId();
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      // Named by the visible text when there is one, so the two never drift apart.
      {...(hideLabel
        ? { "aria-label": label }
        : { "aria-labelledby": labelId })}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
        // The off track is the 3:1 control outline colour: it has to read as a control on a
        // white card and on the page, which a tint of the card colour never did.
        checked ? "bg-primary" : "bg-input"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-surface shadow-sm transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
  if (hideLabel) return control;
  return (
    <label className="flex cursor-pointer items-center gap-3 text-sm">
      {control}
      <span id={labelId}>{label}</span>
    </label>
  );
}
