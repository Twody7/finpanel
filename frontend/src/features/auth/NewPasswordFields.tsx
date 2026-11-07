import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import * as zxcvbnCommonPackage from "@zxcvbn-ts/language-common";
import * as zxcvbnEnPackage from "@zxcvbn-ts/language-en";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { passwordProblem, passwordProblemKey } from "./password";

// Built once at module scope: loading the dictionaries and constructing the matcher is
// relatively expensive, and the options never change between renders. Only the pages that
// set a password import this module, so the dictionaries stay out of the main bundle.
const zxcvbn = new ZxcvbnFactory({
  translations: zxcvbnEnPackage.translations,
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
});

/** The zxcvbn score a new password needs, as the backend's `check_password_complexity`. */
export const MIN_SCORE = 3;

/** The password's zxcvbn score (0 for an empty one), worked out once per value. */
export function usePasswordScore(password: string): number {
  return useMemo(
    () => (password ? zxcvbn.check(password).score : 0),
    [password],
  );
}

/** i18n key of the first rule a new password breaks, or null when it is good enough. */
export function newPasswordProblemKey(
  password: string,
  score: number,
): string | null {
  const problem = passwordProblem(password);
  if (problem) return passwordProblemKey[problem];
  return score < MIN_SCORE ? "setup.account.tooWeak" : null;
}

/** Bar fill per level: danger, warning, success, always next to the level in words. */
const METER_FILL = {
  weak: "bg-danger",
  fair: "bg-warning",
  strong: "bg-success",
} as const;

/** The three words the strength meter's four bars are worth saying out loud. */
function strengthLevel(score: number): "weak" | "fair" | "strong" {
  if (score >= MIN_SCORE) return "strong";
  return score >= 2 ? "fair" : "weak";
}

/**
 * A new password's values, its rules, and when to show them: once a field has been left or
 * the form was submitted. For the forms that hold nothing but a password (Change password,
 * the first sign-in); the setup wizard's Account step keeps its own, as it has more fields.
 */
export function useNewPassword() {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState({ password: false, confirm: false });
  const [submitted, setSubmitted] = useState(false);
  const score = usePasswordScore(password);
  const ruleKey = newPasswordProblemKey(password, score);
  const passwordRule = ruleKey ? t(ruleKey) : null;
  const confirmRule = confirm !== password ? t("setup.account.mismatch") : null;
  return {
    password,
    confirm,
    passwordRule,
    confirmRule,
    /** Whether a field's message is due: it was left, or the form was submitted. */
    due: (field: "password" | "confirm") => touched[field] || submitted,
    /** Marks the form submitted; true when the new password breaks no rule. */
    submit: () => {
      setSubmitted(true);
      return !passwordRule && !confirmRule;
    },
    reset: () => {
      setPassword("");
      setConfirm("");
      setTouched({ password: false, confirm: false });
      setSubmitted(false);
    },
    fields: {
      password,
      confirm,
      score,
      onPasswordChange: setPassword,
      onConfirmChange: setConfirm,
      onPasswordBlur: () => setTouched((p) => ({ ...p, password: true })),
      onConfirmBlur: () => setTouched((p) => ({ ...p, confirm: true })),
    },
  };
}

type Props = {
  password: string;
  confirm: string;
  score: number;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  onPasswordBlur: () => void;
  onConfirmBlur: () => void;
  passwordLabel: string;
  confirmLabel: string;
  /** The message shown under each field, if any (the caller decides when one is due). */
  passwordError?: string;
  confirmError?: string;
  /** Classes for each of the two inputs (a width, say). */
  inputClassName?: string;
};

/**
 * A new password with its four-bar strength meter, then its confirmation. Two siblings, so
 * the parent lays them out: stacked in a column, or side by side in a grid.
 */
export function NewPasswordFields({
  password,
  confirm,
  score,
  onPasswordChange,
  onConfirmChange,
  onPasswordBlur,
  onConfirmBlur,
  passwordLabel,
  confirmLabel,
  passwordError,
  confirmError,
  inputClassName,
}: Props) {
  const { t } = useTranslation();
  const level = strengthLevel(score);
  return (
    <>
      <div className="flex flex-col gap-2">
        <PasswordInput
          className={inputClassName}
          label={passwordLabel}
          autoComplete="new-password"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          onBlur={onPasswordBlur}
          required
          error={passwordError}
        />
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="flex flex-1 gap-1"
            data-testid="password-strength"
          >
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                // A typed password always lights the first bar, so "weak" is never an empty
                // track. The fill follows the level; the word beside it carries the meaning.
                className={`h-1.5 flex-1 rounded-full transition-colors ${
                  password && i < Math.max(score, 1)
                    ? METER_FILL[level]
                    : "bg-border-strong"
                }`}
              />
            ))}
          </div>
          {/* The bars are decorative; this is the same reading in words, announced as it
              changes. */}
          <span
            aria-live="polite"
            className="min-w-[9.5rem] whitespace-nowrap text-right text-xs text-text-muted"
          >
            {password
              ? t("setup.account.strength", {
                  level: t(`setup.account.strengthLevel.${level}`),
                })
              : ""}
          </span>
        </div>
      </div>
      <PasswordInput
        className={inputClassName}
        label={confirmLabel}
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => onConfirmChange(e.target.value)}
        onBlur={onConfirmBlur}
        required
        error={confirmError}
      />
    </>
  );
}
