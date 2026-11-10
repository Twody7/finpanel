import { fromUnits, toUnits } from "@/shared/decimal";

/** One currency unit in `toUnits`' minor units (four decimals). */
const ONE = 10_000n;

const floorDiv = (a: bigint, b: bigint) =>
  a / b - (a % b !== 0n && a < 0n !== b < 0n ? 1n : 0n);
const ceilDiv = (a: bigint, b: bigint) => -floorDiv(-a, b);

export type YScale = {
  /** The bottom of the plot: 0, or a round step below the lowest figure. */
  min: string;
  max: string;
  /** Round values from `min` to `max`, ascending: where the gridlines go. */
  ticks: string[];
};

/**
 * The history's y scale: always from 0 (or lower, below a negative figure), so the plot is
 * honest when Total dwarfs Liquid, up to a round step over the highest figure. The step is
 * 1, 2, 2.5 or 5 times a power of ten, the smallest that cuts the range into at most four
 * parts: 4 or 5 gridlines from 0. Exact, in the decimal strings' own minor units.
 */
export function yScale(values: string[]): YScale {
  const units = values.map(toUnits);
  let lo = units.reduce((m, v) => (v < m ? v : m), 0n);
  let hi = units.reduce((m, v) => (v > m ? v : m), 0n);
  // Nothing but zeros: a scale of a few units, so the line sits on its baseline.
  if (hi === lo) hi = lo + 4n * ONE;
  const raw = ceilDiv(hi - lo, 4n);
  let mag = 1n;
  while (mag * 10n <= raw) mag *= 10n;
  const step =
    [mag, 2n * mag, mag >= 10n ? (25n * mag) / 10n : null, 5n * mag, 10n * mag]
      .filter((s): s is bigint => s !== null)
      .find((s) => s >= raw) ?? 10n * mag;
  lo = floorDiv(lo, step) * step;
  hi = ceilDiv(hi, step) * step;
  const ticks: string[] = [];
  for (let v = lo; v <= hi; v += step) ticks.push(fromUnits(v));
  return { min: fromUnits(lo), max: fromUnits(hi), ticks };
}

/** Labels closer than this collide. */
export const LABEL_GAP = 48;
const STEPS = [1, 2, 3, 6, 12];
/** From this many points, only Januaries are labelled (and dots wait for a hover). */
export const DENSE = 37;

/** Every how many months a month end is labelled: the smallest step keeping labels apart. */
export function labelStep(slot: number, count: number) {
  if (count >= DENSE) return 12;
  return STEPS.find((k) => k * slot >= LABEL_GAP) ?? 12;
}

export type XLabel = { index: number; today: boolean; year: boolean };

/**
 * Which points the x axis names: month ends every `labelStep` months, aligned so January is
 * one of them, and Today, always, last. A month label within 48px of Today gives way to it.
 * The first label and every January carry the year under the month.
 */
export function xLabels(days: string[], slot: number): XLabel[] {
  const last = days.length - 1;
  const k = labelStep(slot, days.length);
  const out: XLabel[] = [];
  days.slice(0, last).forEach((day, index) => {
    const month = Number(day.slice(5, 7));
    if ((month - 1) % k !== 0) return;
    if ((last - index) * slot < LABEL_GAP) return;
    out.push({ index, today: false, year: out.length === 0 || month === 1 });
  });
  out.push({ index: last, today: true, year: false });
  return out;
}

/** The last day of a day's month ("2026-11-10" → "2026-11-30"), as a calendar day. */
export function monthEnd(day: string) {
  const [y, m] = day.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${day.slice(0, 8)}${String(last).padStart(2, "0")}`;
}

/** "31 Oct 2026", for a calendar day: in UTC, so it never slips a day. */
export function fullDay(day: string, vocab: string) {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}
