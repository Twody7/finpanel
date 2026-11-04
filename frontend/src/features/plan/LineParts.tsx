import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { errorMessage } from "@/shared/api/errorMessage";
import { toUnits } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Spinner } from "@/shared/ui/Button";
import { FieldError } from "@/shared/ui/field";
import { IconButton } from "@/shared/ui/IconButton";
import { Input } from "@/shared/ui/Input";
import { useSetLine, type LineIn } from "./api";
import { useMoney, withAmount } from "./money";
import { AMOUNT, trim2 } from "./planState";

type Line = {
  rule_id: string;
  label: string;
  estimate: string;
  months: number;
  amount: string;
  overridden: boolean;
  /** Bills only: what the estimate rests on (an income reads from `months`). */
  basis?: "average" | "last_payment" | "entered" | "none";
};

/**
 * One expected income or bill, saved on its own: its own pending state and its own error,
 * shown under the row that asked (UX spec ground rules).
 */
export function useLineSave(month: string, ruleId: string) {
  const { t } = useTranslation();
  const set = useSetLine(month);
  const [error, setError] = useState<string | null>(null);
  /** Resolves true when saved, false when it failed (the error is shown under the row). */
  const save = async (body: LineIn) => {
    setError(null);
    try {
      await set.mutateAsync({ ruleId, body });
      return true;
    } catch (e) {
      setError(errorMessage(e, t));
      return false;
    }
  };
  return { save, saving: set.isPending, error };
}

/**
 * "Estimate, based on 3 months", "Estimate: last payment", "Amount you entered", "No history
 * yet: ...", or "Your amount · estimate €60.00", after an optional state ("Not arrived yet ·
 * ...") or a bill's schedule ("Every year · March · ...").
 */
export function LineHint({
  line,
  currency,
  prefix,
}: {
  line: Line;
  currency: string;
  prefix?: string;
}) {
  const { t } = useTranslation();
  const { money } = useMoney(currency);
  let text: ReactNode;
  if (line.overridden) {
    text = withAmount(t, "plan.yourAmount", money(line.estimate));
  } else if (line.basis === "last_payment") {
    text = t("plan.estimateLast");
  } else if (line.basis === "entered") {
    text = t("plan.entered");
  } else if (line.months === 0) {
    text = t("plan.noHistory");
  } else {
    text = t("plan.estimate", { count: line.months });
  }
  return (
    <span className="text-xs text-text-muted">
      {prefix && `${prefix} · `}
      {text}
    </span>
  );
}

/**
 * The amount for this month: text, validated on Enter or blur, saved only when it changed.
 * The draft stays a string end to end; only `toUnits` compares it.
 */
export function AmountEditor({
  label,
  value,
  disabled,
  invalid,
  errorId,
  onInvalid,
  onCommit,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  invalid: boolean;
  /** The id of the FieldError the row shows under itself while `invalid`. */
  errorId: string;
  onInvalid: (invalid: boolean) => void;
  onCommit: (amount: string) => Promise<boolean>;
}) {
  const shown = trim2(value);
  const [draft, setDraft] = useState(shown);
  const busy = useRef(false);
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    setDraft(shown);
    onInvalid(false);
    // onInvalid is a state setter of the row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const commit = () => {
    if (busy.current) return;
    const next = draft.trim();
    if (!AMOUNT.test(next)) {
      onInvalid(true);
      return;
    }
    onInvalid(false);
    if (toUnits(next) === toUnits(shown)) {
      setDraft(shown);
      return;
    }
    busy.current = true;
    void onCommit(next).then((saved) => {
      busy.current = false;
      // What the server now holds is what shows, even when it answers with the same figure.
      if (saved) setDraft(latest.current);
    });
  };

  return (
    <Input
      label={label}
      hideLabel
      type="text"
      inputMode="decimal"
      autoComplete="off"
      className="w-32 text-right tabular-nums"
      value={draft}
      disabled={disabled}
      aria-invalid={invalid}
      aria-describedby={invalid ? errorId : undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** The invalid-amount and save-error lines, under the row that asked. */
export function LineFeedback({
  invalid,
  errorId,
  error,
}: {
  invalid: boolean;
  errorId: string;
  error: string | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      {invalid && (
        <FieldError id={errorId}>{t("plan.amountInvalid")}</FieldError>
      )}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
    </>
  );
}

/** The spinner while saving, else the "use the estimate" button for an overridden amount. */
export function ResetSlot({
  saving,
  overridden,
  label,
  onReset,
}: {
  saving: boolean;
  overridden: boolean;
  label: string;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="flex h-8 w-8 items-center justify-center">
      {saving ? (
        <Spinner className="h-4 w-4 text-text-muted" />
      ) : overridden ? (
        <IconButton
          size="sm"
          label={t("plan.useEstimate", { label })}
          onClick={onReset}
          icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />}
        />
      ) : null}
    </span>
  );
}
