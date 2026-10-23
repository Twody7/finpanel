import { forwardRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Input } from "@/shared/ui/Input";
import { amountForInput } from "./amount";

/**
 * An optional sign (a real minus too), digits, then up to four decimals after "." or up to
 * two after a decimal ",". A comma before three digits ("3,685") is a thousands separator,
 * so it is refused rather than read as 3.685. (Not `expenses/amountInput`: a balance may be
 * zero and keeps the stored four decimals.)
 */
const TYPED = /^([+\-−])?\s*(\d+)(?:\.(\d{1,4})|,(\d{1,2}))?$/;

/**
 * A typed balance as the decimal string the API takes ("-12.5"), or null when it isn't one
 * number. Zero and negative balances are real ones. By string, never through Number.
 */
export function parseBalance(text: string): string | null {
  const m = TYPED.exec(text.trim());
  if (!m) return null;
  const negative = m[1] === "-" || m[1] === "−";
  const whole = m[2]!.replace(/^0+(?=\d)/, "");
  const fraction = m[3] ?? m[4];
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * The state behind a `ManualBalanceField`: the raw text (the stored balance as an input shows
 * it), its error, shown on blur and on submit and cleared as soon as it is edited, and
 * `check`, which a Save calls first: the balance to send, or null after showing the error.
 */
export function useBalanceInput(current: string | null | undefined) {
  const { t } = useTranslation();
  const [value, setValue] = useState(current ? amountForInput(current) : "");
  const [error, setError] = useState<string>();
  const invalid = () => t("accounts.manage.balanceInvalid");
  return {
    value,
    error,
    setValue,
    bind: {
      value,
      error,
      onChange: (next: string) => {
        setValue(next);
        setError(undefined);
      },
      // An empty field is not an error until Save: leaving it is no attempt to save.
      onBlur: () =>
        setError(
          value.trim() && parseBalance(value) === null ? invalid() : undefined,
        ),
    },
    check: (): string | null => {
      const parsed = parseBalance(value);
      if (parsed === null) setError(invalid());
      return parsed;
    },
  };
}

type Props = {
  /** The account's name, as the household calls it. */
  name: string;
  /** The balance's currency. */
  currency: string;
  /** The balance being replaced, as stored; null when it has none yet. */
  current: string | null;
  value: string;
  error?: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  className?: string;
};

/**
 * A manual account's balance, the one field for it wherever it is set (Manage account on the
 * Accounts tab, Cash at brokers and exchanges on Investments): the same value reached from
 * two places, so one label, one hint and one rule. The balance being replaced stays in view
 * as the hint while it is edited; the hint is plain text, so under "Hide amounts" it says
 * "hidden" in place of the figure.
 */
export const ManualBalanceField = forwardRef<HTMLInputElement, Props>(
  function ManualBalanceField(
    {
      name,
      currency,
      current,
      value,
      error,
      onChange,
      onBlur,
      className = "w-48",
    },
    ref,
  ) {
    const { t } = useTranslation();
    const locale = useLocale();
    const [hidden] = useHideAmounts();
    const hint =
      current === null
        ? t("accounts.manage.balanceHint", { account: name })
        : t("accounts.manage.previousBalance", {
            account: name,
            amount: hidden
              ? t("common.amountHidden")
              : formatMoney(current, currency, locale),
          });
    return (
      <Input
        ref={ref}
        className={`${className} text-right tabular-nums`}
        label={t("accounts.manage.balance", { currency })}
        inputMode="decimal"
        autoComplete="off"
        hint={hint}
        error={error}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
    );
  },
);
