import { useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";

type Opts = { signDisplay?: "auto" | "always" | "exceptZero" };

/**
 * Every figure on the plan page: formatted in the household's locale and wrapped in
 * `Sensitive`, so "Hide amounts" blurs it. `text` is for the rare string that can't hold a node.
 */
export function useMoney(currency: string) {
  const { i18n } = useTranslation();
  const household = useLocale();
  const locale = displayLocale(i18n.language, household);
  const text = useCallback(
    (value: string, opts?: Opts) => formatMoney(value, currency, locale, opts),
    [currency, locale],
  );
  const money = useCallback(
    (value: string, opts?: Opts): ReactNode => (
      <Sensitive>{text(value, opts)}</Sensitive>
    ),
    [text],
  );
  /** A whole-number amount ("€10"): a rounding step is never cents. */
  const whole = useCallback(
    (value: string) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
        maximumFractionDigits: 0,
      }).format(value as never),
    [currency, locale],
  );
  return { money, text, whole, locale };
}

const MARK = "\u0001";

/**
 * A translated sentence with a money figure in it, the figure kept as its own node so
 * `Sensitive` can blur it: "Nothing to split — short by {{amount}}".
 */
export function withAmount(
  t: TFunction,
  key: string,
  amount: ReactNode,
  extra: Record<string, unknown> = {},
): ReactNode {
  const [before, after = ""] = (
    t(key, {
      ...extra,
      amount: MARK,
      interpolation: { escapeValue: false },
    }) as string
  ).split(MARK);
  return (
    <>
      {before}
      {amount}
      {after}
    </>
  );
}
