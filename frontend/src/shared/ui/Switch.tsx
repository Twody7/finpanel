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
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full ring-1 ring-text-muted/30 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50 ${
        // The off state used to be bg-surface-muted, which is the colour of the cards these
        // switches sit on: the track simply vanished. A tint of the muted text always reads.
        checked ? "bg-accent" : "bg-text-muted/30"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-surface transition ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
  if (hideLabel) return control;
  return (
    <label className="flex items-center gap-2 text-sm">
      {control}
      <span id={labelId}>{label}</span>
    </label>
  );
}
