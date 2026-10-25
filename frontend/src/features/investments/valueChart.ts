import { add, ratio } from "@/shared/decimal";
import { monthName } from "@/features/expenses/overview/labels";
import { shortDay } from "./units";

/**
 * The Value card's geometry, kept apart from the DOM (UX review value-card §2.4): the scales,
 * the nice ticks, the x labels, the lines as paths and the nearest point to a pointer.
 * Everything here is pixels and proportions; amounts stay decimal strings and become numbers
 * only through `ratio`, for geometry.
 */

export type ValuePoint = { day: string; value: string; put_in: string };
export type ValueRange = "last_30_days" | "since_year" | "all";

/** A calendar day ("YYYY-MM-DD") as a whole number of days, for the x scale. */
export function dayNumber(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86_400_000;
}

const asNumber = (amount: string) => ratio(amount, "1");

/** Where the dotted line is at a point: the first value plus what was put in since. */
export const putInLevel = (first: ValuePoint, p: ValuePoint) =>
  add(first.value, p.put_in);

const STEPS = [1, 2, 2.5, 5];
/** A tick without float noise: 0.1 × 3 is 0.3, not 0.30000000000000004. */
const clean = (n: number) => Number(n.toPrecision(12));

/**
 * Ticks every 1, 2, 2.5 or 5 × 10ᵏ, the smallest step whose ticks cover `lo`..`hi` with at
 * most `max` of them. The outer ticks are the domain.
 */
export function niceTicks(lo: number, hi: number, max: number) {
  const span = Math.max(hi - lo, Number.EPSILON);
  for (let k = Math.floor(Math.log10(span / max)) - 1; ; k++) {
    for (const m of STEPS) {
      const step = clean(m * 10 ** k);
      const first = Math.floor(clean(lo / step));
      const last = Math.ceil(clean(hi / step));
      if (last - first + 1 <= max) {
        const ticks = [];
        for (let i = first; i <= last; i++) ticks.push(clean(i * step));
        return { step, ticks };
      }
    }
  }
}

/** Never less than this share of the top: a flat line's cents are no zig-zag. */
const MIN_SPAN = 0.02;
const PAD = 0.08;

/**
 * One y scale for both lines: over every value and every dotted-line level, at least 2% of
 * the top (and one currency unit) tall, padded 8% each way, snapped to nice ticks.
 */
export function yDomain(points: ValuePoint[], maxTicks: number) {
  const first = points[0]!;
  const levels = points.flatMap((p) => [
    asNumber(p.value),
    asNumber(putInLevel(first, p)),
  ]);
  let min = Math.min(...levels);
  let max = Math.max(...levels);
  const least = Math.max(Math.abs(max) * MIN_SPAN, 1);
  if (max - min < least) {
    const mid = (max + min) / 2;
    min = mid - least / 2;
    max = mid + least / 2;
  }
  const pad = (max - min) * PAD;
  const floor = Math.min(...levels) >= 0 ? 0 : -Infinity;
  const { step, ticks } = niceTicks(
    Math.max(min - pad, floor),
    max + pad,
    maxTicks,
  );
  return { step, ticks, lo: ticks[0]!, hi: ticks.at(-1)! };
}

const px = (n: number) => Math.round(n * 100) / 100;
const path = (pts: { x: number; y: number }[]) =>
  pts.map((p, i) => `${i ? "L" : "M"}${px(p.x)},${px(p.y)}`).join(" ");

/**
 * The plot in pixels: x by date from the first day to today, y on the shared scale. The wash
 * runs under the value line down to the plot's bottom.
 */
export function chartGeometry(
  points: ValuePoint[],
  width: number,
  height: number,
  maxTicks: number,
) {
  const first = points[0]!;
  const d0 = dayNumber(first.day);
  const span = Math.max(dayNumber(points.at(-1)!.day) - d0, 1);
  const { lo, hi, step, ticks } = yDomain(points, maxTicks);
  const x = (day: string) => ((dayNumber(day) - d0) / span) * width;
  const y = (amount: string) =>
    height - ((asNumber(amount) - lo) / (hi - lo)) * height;
  const xs = points.map((p) => x(p.day));
  const value = points.map((p, i) => ({ x: xs[i]!, y: y(p.value) }));
  const putIn = points.map((p, i) => ({
    x: xs[i]!,
    y: y(putInLevel(first, p)),
  }));
  const valuePath = path(value);
  return {
    xs,
    value,
    putIn,
    valuePath,
    putInPath: path(putIn),
    washPath: `${valuePath} L${px(xs.at(-1)!)},${height} L${px(xs[0]!)},${height} Z`,
    step,
    ticks: ticks.map((t) => ({
      value: t,
      y: height - ((t - lo) / (hi - lo)) * height,
    })),
  };
}

/** The index of the point nearest to `x`, by binary search over the points' x. */
export function nearest(xs: number[], x: number) {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[hi]! - x) < Math.abs(x - xs[lo]!) ? hi : lo;
}

export type XLabel = {
  x: number;
  label: string;
  align: "start" | "center" | "end";
};

/** Labels closer than this (centre to centre) are thinned. */
const LABEL_GAP = 56;
/** "All" counts in years past this many days, as the server samples weekly past them. */
const DAILY_DAYS = 400;

const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/**
 * The x axis's labels (§2.4): by range, the first day, the middle and Today (Last 30 days),
 * month names on their 1st (Since January; All within 400 days, January as its year), or each
 * year on 1 January (All beyond). A span under a week shows its two ends. Thinned to keep
 * 56px between neighbours: every other one goes until they fit, and the last always stays.
 */
export function xLabels(
  points: ValuePoint[],
  range: ValueRange,
  width: number,
  vocab: string,
  words: { today: string },
): XLabel[] {
  const d0 = dayNumber(points[0]!.day);
  const d1 = dayNumber(points.at(-1)!.day);
  const span = Math.max(d1 - d0, 1);
  const ends = [
    { day: d0, label: shortDay(iso(d0), vocab) },
    { day: d1, label: words.today },
  ];
  let found: { day: number; label: string }[] = [];
  if (d1 - d0 < 7) found = ends;
  else if (range === "last_30_days") {
    const mid = Math.round((d0 + d1) / 2);
    found = [
      ends[0]!,
      { day: mid, label: shortDay(iso(mid), vocab) },
      ends[1]!,
    ];
  } else {
    const years = range === "all" && d1 - d0 > DAILY_DAYS;
    for (let d = d0; d <= d1; d++) {
      const day = iso(d);
      if (!day.endsWith("-01")) continue;
      const january = day.slice(5, 7) === "01";
      if (years && !january) continue;
      found.push({
        day: d,
        label:
          years || (range === "all" && january)
            ? day.slice(0, 4)
            : monthName(day.slice(0, 7), vocab, "short"),
      });
    }
    if (found.length < 2) found = ends;
  }
  const placed = found.map((c) => ({ ...c, x: ((c.day - d0) / span) * width }));
  return thin(placed).map(({ x, label }) => ({
    x,
    label,
    align:
      x <= LABEL_GAP / 2
        ? "start"
        : x >= width - LABEL_GAP / 2
          ? "end"
          : "center",
  }));
}

function thin<T extends { x: number }>(labels: T[]): T[] {
  if (labels.length <= 2) return labels;
  const last = labels.at(-1)!;
  for (let stride = 1; ; stride++) {
    const kept = labels.slice(0, -1).filter((_, i) => i % stride === 0);
    const apart = kept.every(
      (l, i) => i === 0 || l.x - kept[i - 1]!.x >= LABEL_GAP,
    );
    if (!apart) continue;
    while (kept.length > 1 && last.x - kept.at(-1)!.x < LABEL_GAP) kept.pop();
    return [...kept, last];
  }
}

/**
 * The rows of the screen reader's table: every point of Last 30 days; otherwise the last
 * point of each month, and today (about 13 a year, rather than 366).
 */
export function tableRows(points: ValuePoint[], range: ValueRange) {
  if (range === "last_30_days") return points;
  return points.filter(
    (p, i) =>
      i === points.length - 1 ||
      points[i + 1]!.day.slice(0, 7) !== p.day.slice(0, 7),
  );
}
