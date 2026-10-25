/**
 * Money arrives as decimal strings (Numeric(18,4)). When the UI has to do arithmetic on it —
 * summing chart segments, comparing to zero, sizing a bar — it goes through exact BigInt
 * minor units here, never through `Number`/`parseFloat`, so no cent is lost to binary
 * floating point. `ratio` is the one function that returns a `number`: a dimensionless
 * proportion for SVG geometry, never an amount.
 */
const SCALE = 4;
const FACTOR = 10n ** BigInt(SCALE);
const PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/;

export function toUnits(s: string): bigint {
  const m = PATTERN.exec(s.trim());
  if (!m) throw new Error(`not a decimal string: ${s}`);
  const fraction = (m[3] ?? "").padEnd(SCALE, "0").slice(0, SCALE);
  const units = BigInt(m[2] + fraction);
  return m[1] === "-" ? -units : units;
}

export function fromUnits(u: bigint): string {
  const negative = u < 0n;
  const a = negative ? -u : u;
  const whole = a / FACTOR;
  const fraction = (a % FACTOR).toString().padStart(SCALE, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

export const add = (a: string, b: string) => fromUnits(toUnits(a) + toUnits(b));
export const sum = (xs: string[]) =>
  fromUnits(xs.reduce((acc, x) => acc + toUnits(x), 0n));
export const negate = (a: string) => fromUnits(-toUnits(a));
export const abs = (a: string) => {
  const u = toUnits(a);
  return fromUnits(u < 0n ? -u : u);
};
export const sign = (a: string): -1 | 0 | 1 => {
  const u = toUnits(a);
  return u < 0n ? -1 : u > 0n ? 1 : 0;
};
export const compare = (a: string, b: string): -1 | 0 | 1 =>
  sign(fromUnits(toUnits(a) - toUnits(b)));

export function ratio(a: string, b: string): number {
  const denominator = toUnits(b);
  if (denominator === 0n) return 0;
  return Number((toUnits(a) * 1_000_000n) / denominator) / 1_000_000;
}

/**
 * What share of `b` is `a`, in percent units with four decimals ("47.0003"), cut, never
 * rounded through a float: a legend's percentage, formatted from the string. 0 of nothing.
 */
export function percentOf(a: string, b: string): string {
  const denominator = toUnits(b);
  if (denominator === 0n) return fromUnits(0n);
  return fromUnits((toUnits(a) * 100n * FACTOR) / denominator);
}

/**
 * The same exact arithmetic at another scale: units and unit prices carry ten decimals
 * (Numeric(28,10)), where money's four would round a coin's fraction away. Digits beyond
 * `scale` are cut, never rounded through a float.
 */
export function toScaled(s: string, scale: number): bigint {
  const m = PATTERN.exec(s.trim());
  if (!m) throw new Error(`not a decimal string: ${s}`);
  const fraction = (m[3] ?? "").padEnd(scale, "0").slice(0, scale);
  const units = BigInt(m[2] + fraction);
  return m[1] === "-" ? -units : units;
}

/** A scaled integer back as a decimal string, trailing zeros trimmed ("12", "0.5", "-0.0064"). */
export function fromScaled(u: bigint, scale: number): string {
  const negative = u < 0n;
  const a = negative ? -u : u;
  const factor = 10n ** BigInt(scale);
  const whole = a / factor;
  const fraction = (a % factor)
    .toString()
    .padStart(scale, "0")
    .replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** `n / d` for a positive `d`, rounded half to even, as Python's Decimal quantizes. */
function divideHalfEven(n: bigint, d: bigint): bigint {
  const q = n / d;
  const twice = 2n * (n - q * d);
  const over = (twice < 0n ? -twice : twice) - d;
  if (over > 0n || (over === 0n && q % 2n !== 0n))
    return q + (n < 0n ? -1n : 1n);
  return q;
}

/**
 * The market's part of a change, in percent of what was there to move: the base and what was
 * put in since (money taken out never shrinks it), to two places ("87.50"). The same formula
 * as the API's `valuation.market_pct`, so a figure worked out here matches the one it sends.
 * Null when the base and what was put in come to nothing or less.
 */
export function marketPct(
  change: string,
  base: string,
  putIn: string,
): string | null {
  const added = toUnits(putIn);
  const invested = toUnits(base) + (added > 0n ? added : 0n);
  if (invested <= 0n) return null;
  const hundredths = divideHalfEven(
    (toUnits(change) - added) * 10_000n,
    invested,
  );
  const a = hundredths < 0n ? -hundredths : hundredths;
  const digits = `${a / 100n}.${(a % 100n).toString().padStart(2, "0")}`;
  return hundredths < 0n ? `-${digits}` : digits;
}
