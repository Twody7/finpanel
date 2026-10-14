import { amountForInput } from "@/features/accounts/amount";
import { abs, sign } from "@/shared/decimal";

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

/** Which way the money went, chosen in words beside an amount typed without a sign. */
export type Direction = "out" | "in";

/** A sign typed into an unsigned field: parseAmount would accept it, so it is caught first. */
const SIGNED = /^\s*[+\-−]/;

/**
 * An amount typed into a field whose direction is chosen in words: as parseAmount reads it,
 * or null when it carries a sign, so a forgotten choice can't hide behind a typed minus.
 */
export const parseUnsigned = (text: string): string | null =>
  SIGNED.test(text) ? null : parseAmount(text);

/** The signed value an unsigned amount and its direction stand for. */
export const signedAmount = (direction: Direction, unsigned: string) =>
  direction === "out" ? `-${unsigned}` : unsigned;

/** A stored signed amount as an unsigned form holds it: its direction and the input's text. */
export const directionAndAmount = (
  value: string,
): { direction: Direction; amount: string } => ({
  direction: sign(value) < 0 ? "out" : "in",
  amount: amountForInput(abs(value)),
});
