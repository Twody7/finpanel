import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";

/**
 * A transaction amount: always signed, so direction never rests on colour. Money in takes
 * the success colour as a second cue; money out stays in the body colour, because a list of
 * household spending is mostly outgoings and a column of red would read as an alarm.
 */
export function Amount({
  value,
  currency,
  className = "",
}: {
  value: string;
  currency: string;
  className?: string;
}) {
  const locale = useLocale();
  const incoming = sign(value) > 0;
  return (
    <span
      className={`whitespace-nowrap font-medium tabular-nums ${incoming ? "text-success" : "text-text"} ${className}`}
    >
      {formatMoney(value, currency, locale, { signDisplay: "exceptZero" })}
    </span>
  );
}
