import { useId } from "react";
import type { LucideIcon } from "lucide-react";

type Props = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  /** Unavailable for now (something it depends on is saving): `aria-disabled`, ignoring
   *  presses, but still focusable. A control that becomes `disabled` under the focus drops it. */
  held?: boolean;
  /** For a switch in a table cell, where the column header already names it. */
  hideLabel?: boolean;
  /** A line under the label saying what the switch does, announced with it. */
  description?: string;
  /** The id of text elsewhere that describes it (a card's description, beside a hidden label). */
  describedBy?: string;
  /** Drawn between the control and the label (part of the label, so it toggles too). */
  icon?: LucideIcon;
};

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  held,
  hideLabel,
  description,
  describedBy,
  icon: Icon,
}: Props) {
  const labelId = useId();
  const descId = `${labelId}-desc`;
  const described = !!description && !hideLabel;
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      // Named by the visible text when there is one, so the two never drift apart.
      {...(hideLabel
        ? { "aria-label": label }
        : { "aria-labelledby": labelId })}
      aria-describedby={described ? descId : describedBy}
      disabled={disabled}
      aria-disabled={held || undefined}
      onClick={() => {
        if (!held) onChange(!checked);
      }}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 ${
        // The off track is the 3:1 control outline colour: it has to read as a control on a
        // white card and on the page, which a tint of the card colour never did.
        checked ? "bg-primary" : "bg-input"
      }${described ? " mt-0.5" : ""}`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-surface shadow-sm transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
  if (hideLabel) return control;
  const icon = Icon && (
    <Icon
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 text-text-muted${described ? " mt-0.5" : ""}`}
    />
  );
  if (described) {
    // Spans, not paragraphs: a label holds only phrasing content.
    return (
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        {control}
        {icon}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span id={labelId} className="font-medium text-text">
            {label}
          </span>
          <span id={descId} className="text-xs text-text-muted">
            {description}
          </span>
        </span>
      </label>
    );
  }
  return (
    <label className="flex cursor-pointer items-center gap-3 text-sm">
      {control}
      {icon}
      <span id={labelId}>{label}</span>
    </label>
  );
}
