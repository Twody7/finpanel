import { forwardRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { decimalMark, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Input } from "@/shared/ui/Input";
import { amountForInput } from "./amount";

/**
 * An optional sign (a real minus too), digits, then up to four decimals after a point or a
 * comma (phone keypads differ). (Not `expenses/amountInput`: a balance may be zero and keeps
 * the stored four decimals.)
 */
const TYPED = /^([+\-−])?\s*(\d+)(?:([.,])(\d{1,4}))?$/;

/**
 * A typed balance as the decimal string the API takes ("-12.5"), or null when it isn't one
 * number. Zero and negative balances are real ones. By string, never through Number. The
 * household's own thousands separator before exactly three digits ("3,685" in English,
 * "1.234" in Portuguese) most likely means a thousand, so it is refused rather than read as
 * 3.685 or 1.234, as the holding forms do (`entryForm.parseNumber`).
 */
export function parseBalance(text: string, locale: string): string | null {
  const m = TYPED.exec(text.trim());
  if (!m) return null;
  const [, sign, digits, mark, fraction] = m;
  const whole = digits!.replace(/^0+(?=\d)/, "");
  if (
    mark &&
    mark !== decimalMark(locale) &&
    /^[1-9]\d{0,2}$/.test(whole) &&
    fraction!.length === 3
  )
    return null;
  const negative = sign === "-" || sign === "−";
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * A stored balance as the field shows it: `amountForInput`, with the household's own decimal
 * mark, so the prefill goes back through `parseBalance` unchanged ("12.345" would read as a
 * thousand in a comma-decimal household and be refused).
 */
export function balanceForInput(amount: string, locale: string): string {
  const mark = decimalMark(locale);
  const shown = amountForInput(amount);
  return mark === "," ? shown.replace(".", ",") : shown;
}

/**
 * The state behind a `ManualBalanceField`: the raw text (the stored balance as an input shows
 * it), its error, shown on blur and on submit and cleared as soon as it is edited, and
 * `check`, which a Save calls first: the balance to send, or null after showing the error.
 */
export function useBalanceInput(current: string | null | undefined) {
  const { t } = useTranslation();
  const locale = useLocale();
  // Undefined until the person types, so the prefill follows the locale once the household
  // has loaded (the first render may still have the default one).
  const [edited, setValue] = useState<string>();
  const value = edited ?? (current ? balanceForInput(current, locale) : "");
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
          value.trim() && parseBalance(value, locale) === null
            ? invalid()
            : undefined,
        ),
    },
    check: (): string | null => {
      const parsed = parseBalance(value, locale);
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
