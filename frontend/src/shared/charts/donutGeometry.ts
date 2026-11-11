import { compare, ratio, sum } from "@/shared/decimal";
import { formatPct } from "@/shared/format";

/**
 * A donut's geometry and its % labels, in a 100×100 box: shared by Investments' split and
 * Net worth's. Exact percentages from the decimal strings; floats only for where arcs go.
 */

/** "47%", or null under half a percent, which the legend says as "<1%". Exact, from the string. */
export function pctLabel(pct: string, locale: string): string | null {
  if (compare(pct, "0.5") < 0) return null;
  return formatPct(pct, locale, { decimals: 0 });
}

/** The smallest slice whose % is drawn on it: from 9%, "47%" fits inside the ring at any
 *  angle, with room for a wider font or "47 %" (UX review feedback-2 §3.3). */
const LABEL_MIN_PCT = "9";

/** The % drawn on a slice, the legend's own; null under 9%, where the legend alone says it. */
export function sliceLabel(pct: string, locale: string): string | null {
  return compare(pct, LABEL_MIN_PCT) >= 0 ? pctLabel(pct, locale) : null;
}

/** The ring's middle radius, where a slice's label sits. */
const LABEL_RADIUS = 38;

/** Where a slice's label goes: its arc's mid-angle, halfway through the ring. */
export function labelAt(start: number, end: number) {
  const a = (((start + end) / 2) * Math.PI) / 180;
  return {
    x: 50 + LABEL_RADIUS * Math.sin(a),
    y: 50 - LABEL_RADIUS * Math.cos(a),
  };
}

/** The smallest slice drawn, in degrees, so it stays visible: geometry only. */
const MIN_DEGREES = 1.2;

/**
 * Each slice's start and end, in degrees clockwise from 12 o'clock. A slice under 1.2° is
 * drawn at 1.2°, taken from the others in proportion, so the circle still closes. The
 * legend's percentages stay exact; this is only where the arcs go.
 */
export function arcAngles(values: string[]) {
  const total = sum(values);
  const raw = values.map((v) => ratio(v, total) * 360);
  const small = raw.map((d) => d < MIN_DEGREES);
  const bumped = small.filter(Boolean).length * MIN_DEGREES;
  const others = raw.reduce((s, d, i) => (small[i] ? s : s + d), 0);
  const scale = others > 0 ? (360 - bumped) / others : 0;
  let at = 0;
  return raw.map((d, i) => {
    const sweep = small[i] ? MIN_DEGREES : d * scale;
    const arc = { start: at, end: at + sweep };
    at += sweep;
    return arc;
  });
}

/** A ring sector: 20 thick, from radius 28 to 48 (a hole of 90px at 160px), in a 100×100
 *  box: thick enough to hold a slice's % (UX review feedback-2 §3.2). */
export function sector(start: number, end: number) {
  const OUTER = 48;
  const INNER = 28;
  const point = (r: number, deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(50 + r * Math.sin(a)).toFixed(3)} ${(50 - r * Math.cos(a)).toFixed(3)}`;
  };
  const large = end - start > 180 ? 1 : 0;
  return [
    `M ${point(OUTER, start)}`,
    `A ${OUTER} ${OUTER} 0 ${large} 1 ${point(OUTER, end)}`,
    `L ${point(INNER, end)}`,
    `A ${INNER} ${INNER} 0 ${large} 0 ${point(INNER, start)}`,
    "Z",
  ].join(" ");
}
