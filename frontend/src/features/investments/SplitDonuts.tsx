import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { compare, percentOf, ratio, sign, sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { Instrument, Overview } from "./api";
import { InstrumentLogo } from "./InstrumentLogo";
import { formatPct, KIND_FILL, KIND_SWATCH, KINDS } from "./units";

/** A slice of a donut and its legend row. */
export type Slice = {
  key: string;
  name: string;
  value: string;
  /** Its share of the worth, in percent units ("47.0002"). */
  pct: string;
  fill: string;
  swatch: string;
  /** The holding a row names, for its logo (a holding slice, or an Other of one). */
  instrument?: Instrument;
  /** How many holdings an Other slice holds. */
  count?: number;
};

/**
 * The holdings donut's colours by slot (rank), validated with the dataviz palette check as a
 * cycle for 2 to 5 slices and 5 + Other: amber, cyan, blue, teal, indigo, then slate for
 * Other. Blue and indigo never touch, nor green and teal (green is left out), and Other only
 * ever touches amber or indigo (UX review feedback-1 §1.4).
 */
const SLOTS = [
  { fill: "fill-chart-6", swatch: "bg-chart-6" },
  { fill: "fill-chart-2", swatch: "bg-chart-2" },
  { fill: "fill-chart-1", swatch: "bg-chart-1" },
  { fill: "fill-chart-4", swatch: "bg-chart-4" },
  { fill: "fill-chart-5", swatch: "bg-chart-5" },
] as const;
const OTHER = { fill: "fill-chart-other", swatch: "bg-chart-other" } as const;
/** At most six segments in a donut: five holdings, then Other. */
const SHOWN = 5;

/** The kinds that have value, in the fixed kind order and colours. */
export function kindSlices(overview: Overview): Slice[] {
  return KINDS.flatMap((kind) =>
    overview.split
      .filter((s) => s.kind === kind && sign(s.value) > 0)
      .map((s) => ({
        key: kind,
        name: kind,
        value: s.value,
        pct: s.pct ?? percentOf(s.value, overview.worth),
        fill: KIND_FILL[kind],
        swatch: KIND_SWATCH[kind],
      })),
  );
}

/**
 * The holdings with value, largest first (ties by name): up to five each with a slice; from
 * six, the five largest and one Other. Never-priced and sold-out lines have no value to show.
 */
export function holdingSlices(overview: Overview): Slice[] {
  const lines = overview.groups
    .flatMap((g) => g.lines)
    .filter((l) => !l.sold_out && l.value !== null && sign(l.value) > 0)
    .sort(
      (a, b) =>
        compare(b.value!, a.value!) ||
        a.instrument.name.localeCompare(b.instrument.name),
    );
  const slices: Slice[] = lines.slice(0, SHOWN).map((l, i) => ({
    key: l.instrument.id,
    name: l.instrument.name,
    value: l.value!,
    pct: percentOf(l.value!, overview.worth),
    ...SLOTS[i]!,
    instrument: l.instrument,
  }));
  const rest = lines.slice(SHOWN);
  if (rest.length > 0) {
    const value = sum(rest.map((l) => l.value!));
    const one = rest.length === 1 ? rest[0]!.instrument : undefined;
    slices.push({
      key: "other",
      name: one?.name ?? "",
      value,
      pct: percentOf(value, overview.worth),
      ...OTHER,
      instrument: one,
      count: rest.length,
    });
  }
  return slices;
}

/** "47%", or null under half a percent, which the legend says as "<1%". Exact, from the string. */
export function pctLabel(pct: string, locale: string): string | null {
  if (compare(pct, "0.5") < 0) return null;
  return formatPct(pct, locale, { decimals: 0 });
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

/** A ring sector: centre radius 40, 16 thick (a hole of about 60%), in a 100×100 box. */
function sector(start: number, end: number) {
  const OUTER = 48;
  const INNER = 32;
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

/** Whether the overview has a split worth showing: at least one half. */
export const splitShown = (overview: Overview) =>
  kindSlices(overview).length >= 2 || holdingSlices(overview).length >= 2;

/**
 * How the worth splits, as two donuts: by kind, and by holding (the five largest and Other).
 * Each half shows only with two slices or more; with neither there is no card. The legend
 * beside each donut is its accessible version (name, %, and the amount for screen readers);
 * the donut is for the eye, and its centre says what is hovered (UX review feedback-1 §1.4).
 */
export function SplitDonuts({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const kinds = kindSlices(overview);
  const holdings = holdingSlices(overview);
  const halves = [
    kinds.length >= 2 && (
      <Half
        key="kinds"
        title={t("investments.split.byKind")}
        slices={kinds}
        nameOf={(s) => t(`investments.kinds.${s.key}`)}
        centre={(n) => t("investments.split.kinds", { count: n })}
        count={kinds.length}
        overview={overview}
      />
    ),
    holdings.length >= 2 && (
      <Half
        key="holdings"
        title={t("investments.split.byHolding")}
        slices={holdings}
        nameOf={(s) =>
          s.count && s.count > 1
            ? t("investments.split.other", { count: s.count })
            : s.name
        }
        centre={(n) => t("investments.split.holdings", { count: n })}
        count={holdings.reduce((n, s) => n + (s.count ?? 1), 0)}
        overview={overview}
        logos
      />
    ),
  ].filter(Boolean);
  if (halves.length === 0) return null;
  return (
    <Card as="section" aria-labelledby={headingId} className={className}>
      <SectionHeader titleId={headingId} title={t("investments.split.title")} />
      <div className="mt-2 [container-type:inline-size]">
        <div className={halves.length > 1 ? HALVES : ""}>{halves}</div>
      </div>
    </Card>
  );
}

/**
 * Two halves side by side from 20rem of the card's width, divided by a rule; stacked below,
 * and again in the 3xl side column, where each half is wide enough to put its legend beside
 * its donut. Literal strings, so Tailwind finds every class.
 */
const HALVES =
  "grid grid-cols-1 divide-y divide-border [@container(min-width:20rem)]:grid-cols-2 [@container(min-width:20rem)]:divide-x [@container(min-width:20rem)]:divide-y-0 3xl:[@container(min-width:20rem)]:grid-cols-1 3xl:[@container(min-width:20rem)]:divide-x-0 3xl:[@container(min-width:20rem)]:divide-y";
const HALF =
  "min-w-0 py-4 first:pt-2 last:pb-0 [container-type:inline-size] [@container(min-width:20rem)]:px-4 [@container(min-width:20rem)]:py-2 [@container(min-width:20rem)]:first:pl-0 [@container(min-width:20rem)]:last:pr-0 3xl:[@container(min-width:20rem)]:px-0 3xl:[@container(min-width:20rem)]:py-4 3xl:[@container(min-width:20rem)]:first:pt-2 3xl:[@container(min-width:20rem)]:last:pb-0";

function Half({
  title,
  slices,
  nameOf,
  centre,
  count,
  overview,
  logos = false,
}: {
  title: string;
  slices: Slice[];
  nameOf: (s: Slice) => string;
  centre: (n: number) => string;
  /** What the centre counts with nothing hovered: kinds, or every holding. */
  count: number;
  overview: Overview;
  logos?: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const root = useRef<HTMLElement>(null);
  const angles = arcAngles(slices.map((s) => s.value));
  const pctOf = (s: Slice) =>
    pctLabel(s.pct, locale) ?? t("investments.split.small");

  // A tap selects a slice; a tap anywhere else clears it.
  useEffect(() => {
    if (active === null) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [active]);

  // Pointer only: every figure is in the legend and the table.
  const hover = (i: number) => ({
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType === "mouse") setActive(i);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType === "mouse") setActive(null);
    },
  });
  const shown = active !== null ? slices[active] : undefined;

  return (
    <section ref={root} aria-labelledby={titleId} className={HALF}>
      <h3 id={titleId} className="mb-3 text-sm font-medium text-text-muted">
        {title}
      </h3>
      <div className="flex flex-col items-center gap-4 [@container(min-width:20rem)]:flex-row [@container(min-width:20rem)]:items-start [@container(min-width:20rem)]:gap-5">
        <div className="relative size-28 shrink-0 [@container(min-width:20rem)]:size-36">
          <svg aria-hidden="true" viewBox="0 0 100 100" className="size-full">
            {slices.map((s, i) => (
              <path
                key={s.key}
                d={sector(angles[i]!.start, angles[i]!.end)}
                className={`stroke-surface transition-opacity duration-fast motion-reduce:transition-none ${s.fill} ${
                  active !== null && active !== i ? "opacity-35" : ""
                }`}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                onClick={() => setActive(i)}
                {...hover(i)}
              />
            ))}
          </svg>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center"
          >
            <span className="text-base font-semibold tabular-nums text-text">
              {shown ? pctOf(shown) : count}
            </span>
            <span className="max-w-[70%] truncate text-xs text-text-muted">
              {shown ? nameOf(shown) : centre(count)}
            </span>
          </div>
        </div>
        <ul className="flex w-full min-w-0 flex-col [@container(min-width:20rem)]:flex-1">
          {slices.map((s, i) => {
            const name = nameOf(s);
            return (
              <li
                key={s.key}
                {...hover(i)}
                className={`-mx-1.5 grid h-7 items-center gap-x-2 rounded-md px-1.5 text-sm transition-colors ${
                  logos
                    ? "grid-cols-[auto_minmax(0,1fr)_auto] [@container(min-width:14rem)]:grid-cols-[auto_auto_minmax(0,1fr)_auto]"
                    : "grid-cols-[auto_minmax(0,1fr)_auto]"
                } ${active === i ? "bg-surface-subtle" : ""}`}
              >
                <span
                  aria-hidden="true"
                  className={`size-2.5 rounded-full ${s.swatch}`}
                />
                {logos && (
                  <span className="hidden [@container(min-width:14rem)]:block">
                    {s.instrument ? (
                      <InstrumentLogo instrument={s.instrument} size="xs" />
                    ) : (
                      <span className="block size-5" />
                    )}
                  </span>
                )}
                <span title={name} className="truncate text-text">
                  {name}
                </span>
                <span className="text-right font-medium tabular-nums">
                  {pctOf(s)}
                  <span className="sr-only">
                    {", "}
                    <Sensitive>
                      {formatMoney(s.value, overview.currency, locale)}
                    </Sensitive>
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** The card's outline while the overview loads: two donuts and their legends. */
export function SplitDonutsSkeleton() {
  return (
    <Card aria-hidden="true">
      <Skeleton className="h-5 w-16" />
      <div className="mt-4 grid grid-cols-2 gap-4">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col items-center gap-3">
            <Skeleton className="size-28 rounded-full" />
            <div className="flex w-full flex-col gap-2">
              {[0, 1, 2, 3].map((j) => (
                <Skeleton key={j} className="h-4" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
