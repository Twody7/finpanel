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
