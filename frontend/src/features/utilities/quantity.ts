import { compare } from "@/shared/decimal";
import { formatUnits } from "@/shared/format";

/** A reading as typed: its decimal string (null when cleared), or why it isn't one. */
export type QuantityParse =
  | { ok: true; value: string | null }
  | { ok: false; error: "number" | "decimals" };

/** A reading's scale (`Numeric(18,4)`): more decimals than this are refused, never rounded. */
const DECIMALS = 4;

const escape = (c: string) => (c === "." ? "\\." : c);

/**
 * What a person typed into a Used cell, read with the household's decimal mark `sep`. The
 * other mark (or a space) groups thousands in threes ("1.412,5", "1 412,5"); typed alone
 * between digits that aren't a group of three ("12.5" in a comma household), it is read as
 * the decimal mark. Readings are 0 or more. By string, never through Number: the text is the
 * value, so no digit is lost or invented. The value comes back without trailing zeros.
 */
export function parseQuantity(text: string, sep: "," | "."): QuantityParse {
  const s = text.trim();
  if (s === "") return { ok: true, value: null };
  const other = sep === "," ? "." : ",";
  const group = `[${escape(other)}\\s]`;
  const typed = new RegExp(
    `^(\\d{1,3}(?:${group}\\d{3})+|\\d+)?(?:${escape(sep)}(\\d*))?$`,
  ).exec(s);
  // The other mark once, between digits that are no thousands group: a decimal typed so.
  const otherDecimal = new RegExp(`^(\\d*)${escape(other)}(\\d+)$`).exec(s);
  const m = typed ?? otherDecimal;
  if (!m || (!m[1] && !m[2])) return { ok: false, error: "number" };
  const fraction = (m[2] ?? "").replace(/0+$/, "");
  if ((m[2] ?? "").length > DECIMALS) return { ok: false, error: "decimals" };
  const whole = (m[1] ?? "").replace(/\D/g, "").replace(/^0+(?=\d)/, "") || "0";
  return { ok: true, value: fraction ? `${whole}.${fraction}` : whole };
}

/** A stored reading as the household writes numbers: grouped, no trailing zeros ("1,412.5"). */
export const formatQuantity = (value: string, locale: string) =>
  formatUnits(value, locale, { maxDecimals: DECIMALS });

/** The most decimals any of these readings carries ("245.9000" carries one), 0 to 4. */
export function readingDecimals(values: (string | null)[]): number {
  return values.reduce((most, v) => {
    const fraction = v?.split(".")[1]?.replace(/0+$/, "") ?? "";
    return Math.max(most, Math.min(fraction.length, DECIMALS));
  }, 0);
}

/**
 * A figure worked out from readings (a total, an average) at the readings' own precision,
 * rounded: a year typed in tenths averages "246.0", never "245.9909".
 */
export const formatQuantityAt = (
  value: string,
  locale: string,
  decimals: number,
) =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value as never);

/** Whether two readings are the same number ("312" and "312.0000"); null is no reading. */
export const sameQuantity = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : compare(a, b) === 0;
