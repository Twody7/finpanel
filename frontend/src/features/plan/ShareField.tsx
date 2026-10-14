import { useId } from "react";
import { useTranslation } from "react-i18next";
import { CONTROL, Field } from "@/shared/ui/field";
import { Adornment } from "./Adornment";
import { pct, shareSliderValue, validShare } from "./roleDraft";

/**
 * A destination's share: a slider in 5% steps (arrow keys too), then the number it drives,
 * one row under one "Share" label. The number is the value: it shows the share as typed or
 * stored, so a saved 33.33 stays 33.33 (the slider sits at 35) until either control moves.
 * An empty or unreadable share leaves the slider at 0; it is checked on Save, not here.
 */
export function ShareField({
  value,
  onChange,
  error,
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-err`;
  // The hint is only rendered while there is no error.
  const shownHint = hint && !error ? hintId : undefined;
  return (
    <Field
      id={id}
      label={t("admin.plan.accounts.share")}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={shareSliderValue(value)}
          aria-label={t("admin.plan.accounts.shareSlider")}
          aria-valuetext={
            validShare(value)
              ? t("admin.plan.accounts.shareSliderValue", {
                  value: pct(value.trim()),
                })
              : t("admin.plan.accounts.shareUnset")
          }
          aria-describedby={shownHint}
          onChange={(e) => onChange(e.target.value)}
          className="h-10 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-55"
        />
        <div className="relative shrink-0">
          <input
            id={id}
            inputMode="decimal"
            aria-invalid={!!error}
            aria-describedby={error ? errorId : shownHint}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={`${CONTROL} w-24 shrink-0 pr-8 text-right tabular-nums`}
          />
          <Adornment>%</Adornment>
        </div>
      </div>
    </Field>
  );
}
