import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { compare, percentOf, ratio, sign, sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { Instrument, Line, Overview } from "./api";
import { GroupLogo, InstrumentLogo } from "./InstrumentLogo";
import {
  formatPct,
  INK,
  KIND_FILL,
  KIND_INK,
  KIND_SWATCH,
  KINDS,
  symbolList,
} from "./units";

/** A slice of a donut and its legend row. */
export type Slice = {
  key: string;
  name: string;
  value: string;
  /** Its share of the worth, in percent units ("47.0002"). */
  pct: string;
  fill: string;
  swatch: string;
  /** The ink of its % label, drawn on `fill`. */
  ink: string;
  /** The holding a row names, for its logo (a holding, or one coin in several listings). */
  instrument?: Instrument;
  /** A slice of several holdings: Altcoins, or Other. */
  group?: "altcoins" | "other";
  /** How many holdings a group holds. */
  count?: number;
  /** A group's symbols, largest first, for its row's title. */
  symbols?: string[];
};

/**
 * The holdings donut's colours by slot (rank): amber, cyan, green, blue, teal, indigo, then
 * slate for Other. Validated with the dataviz palette check as a cycle for 2 to 6 named slices
 * and 6 + Other: no neighbours alike for colour-blind readers (UX review feedback-2 §5.3).
 */
const SLOTS = [
  "fill-chart-6",
  "fill-chart-2",
  "fill-chart-3",
  "fill-chart-1",
  "fill-chart-4",
  "fill-chart-5",
] as const;
const SWATCH: Record<string, string> = {
  "fill-chart-1": "bg-chart-1",
  "fill-chart-2": "bg-chart-2",
  "fill-chart-3": "bg-chart-3",
  "fill-chart-4": "bg-chart-4",
  "fill-chart-5": "bg-chart-5",
  "fill-chart-6": "bg-chart-6",
  "fill-chart-other": "bg-chart-other",
};
const OTHER_FILL = "fill-chart-other";
/**
 * At most seven slices: six named and Other, one hue each. An eighth would repeat a hue
 * (Ruling 49).
 */
export const MAX_SLICES = 7;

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
        ink: KIND_INK[kind],
      })),
  );
}

type Part = Omit<Slice, "pct" | "fill" | "swatch" | "ink"> & {
  crypto: boolean;
};

const largestFirst = (a: Part, b: Part) =>
  compare(b.value, a.value) || a.name.localeCompare(b.name);

/** Lines of one coin (one CoinGecko id) as one part, under the larger line's name and logo. */
function oneCoin(key: string, lines: Line[]): Part {
  const top = [...lines].sort((a, b) => compare(b.value!, a.value!))[0]!;
  return {
    key,
    name: top.instrument.name,
    value: lines.length === 1 ? top.value! : sum(lines.map((l) => l.value!)),
    instrument: top.instrument,
    crypto: true,
  };
}

/**
 * The By holding slices (Ruling 46): Bitcoin and Ether alone, found by their CoinGecko id and
 * never by ticker ("BTC" may be an exchange-traded product; Kraken says "XBT"); every other
 * coin summed as Altcoins, unless there is only one; each ETF, stock, fund and other holding
 * on its own. Largest first, ties by name. Over seven slices, the coins stay, the largest
 * others fill six, and the rest sum into Other, always last and always of two or more.
 * Never-priced and sold-out lines have no value to show.
 */
export function holdingSlices(overview: Overview): Slice[] {
  const lines = overview.groups
    .flatMap((g) => g.lines)
    .filter((l) => !l.sold_out && l.value !== null && sign(l.value) > 0);
  const coins = new Map<string, Line[]>();
  const parts: Part[] = [];
  for (const line of lines) {
    const { instrument } = line;
    if (instrument.kind !== "crypto") {
      parts.push({
        key: instrument.id,
        name: instrument.name,
        value: line.value!,
        instrument,
        crypto: false,
      });
      continue;
    }
    // A coin without an id is a coin of its own.
    const coin = instrument.coingecko_id ?? `id:${instrument.id}`;
    coins.set(coin, [...(coins.get(coin) ?? []), line]);
  }
  const altcoins: Part[] = [];
  for (const [coin, held] of coins) {
    if (coin === "bitcoin" || coin === "ethereum")
      parts.push(oneCoin(coin, held));
    else
      altcoins.push(
        oneCoin(held.length === 1 ? held[0]!.instrument.id : coin, held),
      );
  }
  if (altcoins.length === 1) parts.push(altcoins[0]!);
  else if (altcoins.length > 1) {
    altcoins.sort(largestFirst);
    parts.push({
      key: "altcoins",
      name: "",
      value: sum(altcoins.map((a) => a.value)),
      group: "altcoins",
      count: altcoins.length,
      symbols: altcoins.map((a) => a.instrument!.symbol),
      crypto: true,
    });
  }
  parts.sort(largestFirst);

  let named = parts;
  let other: Part | undefined;
  if (parts.length > MAX_SLICES) {
    const room = MAX_SLICES - 1 - parts.filter((p) => p.crypto).length;
    const kept = new Set(
      parts
        .filter((p) => !p.crypto)
        .slice(0, room)
        .map((p) => p.key),
    );
    named = parts.filter((p) => p.crypto || kept.has(p.key));
    const rest = parts.filter((p) => !p.crypto && !kept.has(p.key));
    other = {
      key: "other",
      name: "",
      value: sum(rest.map((p) => p.value)),
      group: "other",
      count: rest.length,
      symbols: rest.map((p) => p.instrument!.symbol),
      crypto: false,
    };
  }
  return [...named, ...(other ? [other] : [])].map(
    ({ crypto: _, ...part }, i) => {
      const fill = part.group === "other" ? OTHER_FILL : SLOTS[i]!;
      return {
        ...part,
        pct: percentOf(part.value, overview.worth),
        fill,
        swatch: SWATCH[fill]!,
        ink: INK[fill]!,
      };
    },
  );
}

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
function sector(start: number, end: number) {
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

/** How many donuts the split draws: By kind and By holding each need two slices or more. */
export const halvesOf = (overview: Overview): 0 | 1 | 2 =>
  ((kindSlices(overview).length >= 2 ? 1 : 0) +
    (holdingSlices(overview).length >= 2 ? 1 : 0)) as 0 | 1 | 2;

/**
 * How the worth splits, as two donuts: by kind, and by holding (Bitcoin, Ether, Altcoins and
 * the rest, at most seven slices). Each half shows only with two slices or more; with neither
 * there is no card. Slices of 9% or more carry their %; the legend under each donut is its
 * accessible version (name, %, and the amount for screen readers). By holding names each
 * holding by its ticker beside its logo, the full name in the row's title and for screen
 * readers, so two legends fit the card's fixed column beside the Value card (UX review
 * value-card §1.3). The centre is empty: on hover or tap, By holding shows the slice's logo
 * there (UX review feedback-2 §3–§5).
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
  const more = (list: string, count: number) =>
    t("investments.kpi.leftOut.more", { list, count });
  const pair = kinds.length >= 2 && holdings.length >= 2;
  const halves = [
    kinds.length >= 2 && (
      <Half
        key="kinds"
        title={t("investments.split.byKind")}
        slices={kinds}
        nameOf={(s) => t(`investments.kinds.${s.key}`)}
        overview={overview}
        pair={pair}
      />
    ),
    holdings.length >= 2 && (
      <Half
        key="holdings"
        title={t("investments.split.byHolding")}
        slices={holdings}
        nameOf={(s) =>
          s.group
            ? t(`investments.split.${s.group}`, { count: s.count })
            : s.name
        }
        labelOf={(s) =>
          s.group ? undefined : s.instrument?.symbol || undefined
        }
        titleOf={(s) => (s.symbols ? symbolList(s.symbols, more) : undefined)}
        overview={overview}
        pair={pair}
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
 * Two halves side by side from 25rem of the card's width, divided by a rule, each donut above
 * its legend; stacked below (a phone). Literal strings, so Tailwind finds every class.
 */
const HALVES =
  "grid grid-cols-1 divide-y divide-border [@container(min-width:25rem)]:grid-cols-2 [@container(min-width:25rem)]:divide-x [@container(min-width:25rem)]:divide-y-0";
const HALF =
  "min-w-0 py-4 first:pt-2 last:pb-0 [container-type:inline-size] [@container(min-width:25rem)]:px-5 [@container(min-width:25rem)]:py-2 [@container(min-width:25rem)]:first:pl-0 [@container(min-width:25rem)]:last:pr-0";
/**
 * A lone donut keeps its legend beside it from 21.5rem of its half: the 24.5rem column leaves
 * the half 350px (its card's padding and border taken off), 160 for the donut, 20 between,
 * 170 for the legend.
 */
const ALONE = {
  body: "flex flex-col items-center gap-4 [@container(min-width:21.5rem)]:flex-row [@container(min-width:21.5rem)]:items-start [@container(min-width:21.5rem)]:gap-5",
  legend: "flex w-full min-w-0 flex-col [@container(min-width:21.5rem)]:flex-1",
};
/** One of two: the donut above its legend, the legend at the half's full width. */
const PAIRED = {
  body: "flex flex-col items-center gap-4",
  legend: "flex w-full min-w-0 flex-col",
};

/** The mark the centre shows for a slice: its holding's logo, or its group's. */
function Mark({ slice }: { slice: Slice }) {
  if (slice.group) return <GroupLogo group={slice.group} size="lg" />;
  if (slice.instrument)
    return <InstrumentLogo instrument={slice.instrument} size="lg" />;
  return null;
}

function Half({
  title,
  slices,
  nameOf,
  labelOf = () => undefined,
  titleOf = () => undefined,
  overview,
  pair,
  logos = false,
}: {
  title: string;
  slices: Slice[];
  nameOf: (s: Slice) => string;
  /** What a legend row shows when it isn't the name (a holding's ticker): the name is then
   *  its title and is read before it. */
  labelOf?: (s: Slice) => string | undefined;
  /** A legend row's title, when it says more than the name (a group's symbols). */
  titleOf?: (s: Slice) => string | undefined;
  overview: Overview;
  /** One of two donuts: it stands above its legend. */
  pair: boolean;
  /** By holding: logos in the legend, and the hovered slice's logo in the centre. */
  logos?: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  // The centre keeps the last mark while it fades out.
  const [marked, setMarked] = useState<number | null>(null);
  const root = useRef<HTMLElement>(null);
  const angles = arcAngles(slices.map((s) => s.value));
  const pctOf = (s: Slice) =>
    pctLabel(s.pct, locale) ?? t("investments.split.small");
  const select = (i: number | null) => {
    setActive(i);
    if (i !== null) setMarked(i);
  };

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
      if (e.pointerType === "mouse") select(i);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType === "mouse") setActive(null);
    },
  });
  const dim = (i: number) =>
    active !== null && active !== i ? "opacity-35" : "";
  const mark = logos && marked !== null ? slices[marked] : undefined;
  const layout = pair ? PAIRED : ALONE;

  return (
    <section ref={root} aria-labelledby={titleId} className={HALF}>
      <h3 id={titleId} className="mb-3 text-sm font-medium text-text-muted">
        {title}
      </h3>
      <div className={layout.body}>
        <div className="relative size-40 shrink-0">
          <svg aria-hidden="true" viewBox="0 0 100 100" className="size-full">
            {slices.map((s, i) => (
              <path
                key={s.key}
                d={sector(angles[i]!.start, angles[i]!.end)}
                className={`stroke-surface transition-opacity duration-fast motion-reduce:transition-none ${s.fill} ${dim(i)}`}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                onClick={() => select(i)}
                {...hover(i)}
              />
            ))}
            {/* After every arc, so no arc covers a label. */}
            {slices.map((s, i) => {
              const label = sliceLabel(s.pct, locale);
              if (!label) return null;
              const at = labelAt(angles[i]!.start, angles[i]!.end);
              return (
                <text
                  key={s.key}
                  x={at.x}
                  y={at.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={6.875}
                  className={`pointer-events-none font-semibold tabular-nums transition-opacity duration-fast motion-reduce:transition-none ${s.ink} ${dim(i)}`}
                >
                  {label}
                </text>
              );
            })}
          </svg>
          {logos && (
            <div
              aria-hidden="true"
              data-testid="donut-centre"
              className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-fast motion-reduce:transition-none ${
                active !== null ? "opacity-100" : "opacity-0"
              }`}
            >
              {mark && <Mark slice={mark} />}
            </div>
          )}
        </div>
        <ul className={layout.legend}>
          {slices.map((s, i) => {
            const name = nameOf(s);
            const label = labelOf(s);
            return (
              <li
                key={s.key}
                {...hover(i)}
                className={`-mx-1.5 grid h-7 items-center gap-x-2 rounded-md px-1.5 text-sm transition-colors ${
                  logos
                    ? "grid-cols-[auto_auto_minmax(0,1fr)_auto]"
                    : "grid-cols-[auto_minmax(0,1fr)_auto]"
                } ${active === i ? "bg-surface-subtle" : ""}`}
              >
                <span
                  aria-hidden="true"
                  className={`size-2.5 rounded-full ${s.swatch}`}
                />
                {logos && (
                  <span className="block">
                    {s.group ? (
                      <GroupLogo group={s.group} size="xs" />
                    ) : s.instrument ? (
                      <InstrumentLogo instrument={s.instrument} size="xs" />
                    ) : (
                      <span className="block size-5" />
                    )}
                  </span>
                )}
                {label ? (
                  <span className="min-w-0 truncate">
                    <span className="sr-only">{name}, </span>
                    <span title={titleOf(s) ?? name} className="text-text">
                      {label}
                    </span>
                  </span>
                ) : (
                  <span
                    title={titleOf(s) ?? name}
                    className="truncate text-text"
                  >
                    {name}
                  </span>
                )}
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

/** The card's outline while the overview loads: two donuts, each above its legend. */
export function SplitDonutsSkeleton() {
  return (
    <Card aria-hidden="true" className="h-full">
      <Skeleton className="h-5 w-16" />
      <div className="mt-4 [container-type:inline-size]">
        <div className="grid grid-cols-1 gap-6 [@container(min-width:25rem)]:grid-cols-2 [@container(min-width:25rem)]:gap-10">
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col items-center gap-4">
              <Skeleton className="size-40 rounded-full" />
              <div className="flex w-full flex-col gap-2">
                {[0, 1, 2, 3].map((j) => (
                  <Skeleton key={j} className="h-4" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
