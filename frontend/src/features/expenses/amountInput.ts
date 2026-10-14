/** An optional sign (a real minus too), digits, then up to two decimals after "." or ",". */
const TYPED = /^([+\-−])?\s*(\d+)(?:[.,](\d{1,2}))?$/;

/**
 * What a person typed as an amount, as the decimal string the API takes ("-9.99"), or null
 * when it isn't one amount other than zero. By string, never through Number: the text is the
 * value, so no cent is lost or invented.
 */
export function parseAmount(text: string): string | null {
  const m = TYPED.exec(text.trim());
  if (!m) return null;
  const negative = m[1] === "-" || m[1] === "−";
  const whole = m[2]!.replace(/^0+(?=\d)/, "");
  const cents = (m[3] ?? "").padEnd(2, "0");
  if (/^0+$/.test(whole) && cents === "00") return null;
  return `${negative ? "-" : ""}${whole}.${cents}`;
}
