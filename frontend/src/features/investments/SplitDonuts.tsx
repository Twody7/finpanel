import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ChartPie,
  LayoutGrid,
  ListOrdered,
  type LucideIcon,
} from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { compare, percentOf, ratio, sign, sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import type { Instrument, Line, Overview } from "./api";
import { GroupLogo, IconBadge, InstrumentLogo } from "./InstrumentLogo";
import {
  SECTOR_ICON,
  sectorSplit,
  sectorsPending,
  type SectorKey,
} from "./sectors";
import {
  formatPct,
  INK,
  KIND_FILL,
  KIND_ICON,
  KIND_INK,
  KIND_SWATCH,
  KIND_TINT,
  KINDS,
  symbolList,
  TINT,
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
  /** A kind's or a sector's icon, in its badge. */
  icon?: LucideIcon;
  /** The badge's tint; none for a neutral badge (Other, Unknown). */
  tint?: string;
  /** The sectors an Other slice of By sector holds, largest first. */
  sectors?: SectorKey[];
  /** The holdings Unknown is made of, for its row's title. */
  instrumentIds?: string[];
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
        icon: KIND_ICON[kind],
        tint: KIND_TINT[kind],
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

/** Unknown's grey: no hue of its own, so it never reads as a sector. */
const UNKNOWN = {
  fill: "fill-border-strong",
  swatch: "bg-border-strong",
  ink: "fill-text",
} as const;

/**
 * The By sector slices (charts UX spec §2): the named sectors largest first (ties by name),
 * coloured by rank as By holding is; over seven slices, the largest six (five while Unknown
 * shows) and the rest summed as Other, always of two or more; Unknown last, in grey. Empty
 * sectors are no slices. `nameOf` names a sector, for the ties.
 */
export function sectorSlices(
  overview: Overview,
  nameOf: (key: SectorKey) => string = (key) => key,
): Slice[] {
  const all = sectorSplit(overview).filter((s) => sign(s.value) > 0);
  const unknown = all.find((s) => s.sector === "unknown");
  const named = all
    .filter((s) => s.sector !== "unknown")
    .sort(
      (a, b) =>
        compare(b.value, a.value) ||
        nameOf(a.sector).localeCompare(nameOf(b.sector)),
    );
  const room = MAX_SLICES - (unknown ? 1 : 0);
  const kept = named.length > room ? named.slice(0, room - 1) : named;
  const rest = named.slice(kept.length);
  const slices: Slice[] = kept.map((s, i) => {
    const fill = SLOTS[i]!;
    return {
      key: s.sector,
      name: s.sector,
      value: s.value,
      pct: s.pct,
      fill,
      swatch: SWATCH[fill]!,
      ink: INK[fill]!,
      icon: SECTOR_ICON[s.sector],
      tint: TINT[fill],
    };
  });
  if (rest.length > 0) {
    const value = sum(rest.map((s) => s.value));
    slices.push({
      key: "other",
      name: "",
      value,
      pct: percentOf(value, overview.worth),
      fill: OTHER_FILL,
      swatch: SWATCH[OTHER_FILL]!,
      ink: INK[OTHER_FILL]!,
      group: "other",
      count: rest.length,
      sectors: rest.map((s) => s.sector),
    });
  }
  if (unknown)
    slices.push({
      key: "unknown",
      name: "unknown",
      value: unknown.value,
      pct: unknown.pct,
      ...UNKNOWN,
      icon: SECTOR_ICON.unknown,
      instrumentIds: unknown.instrument_ids,
    });
  return slices;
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

/** Whether By sector has anything to show: a slice other than Unknown, and two slices. */
const sectorsShown = (slices: Slice[]) =>
  slices.length >= 2 && slices.some((s) => s.key !== "unknown");

/** Whether the overview has a split worth showing: at least one half. */
export const splitShown = (overview: Overview) =>
  kindSlices(overview).length >= 2 ||
  holdingSlices(overview).length >= 2 ||
  sectorsShown(sectorSlices(overview));

/** The halves' keys, as their tabs name them; `Tabs` ids are global, hence the prefix. */
type HalfKey = "kind" | "sector" | "holding";
const TAB_ICON: Record<HalfKey, LucideIcon> = {
  kind: LayoutGrid,
  sector: ChartPie,
  holding: ListOrdered,
};
const tabKey = (key: HalfKey) => `split-${key}`;
/** The tab a viewer last picked, on this device only. */
const TAB_STORE = "finpanel.investments.splitTab";

function rememberedTab(): string | null {
  try {
    return localStorage.getItem(TAB_STORE);
  } catch {
    return null;
  }
}

/**
 * The card's layout, decided by the card's own width (`[container:split/inline-size]`), so
 * every half switches at once. Below 44rem one half at a time, behind tabs; from 44rem the
 * halves side by side, divided by a rule, each legend under its donut; legends beside their
 * donuts once every half has room (72rem with three halves, 46rem with two, 22rem with one).
 * Literal strings, so Tailwind finds every class.
 */
const COLUMNS: Record<number, string> = {
  1: "",
  2: "grid grid-cols-1 divide-border [@container_split_(min-width:44rem)]:grid-cols-2 [@container_split_(min-width:44rem)]:divide-x",
  3: "grid grid-cols-1 divide-border [@container_split_(min-width:44rem)]:grid-cols-3 [@container_split_(min-width:44rem)]:divide-x",
};
const BESIDE: Record<number, { plot: string; legend: string }> = {
  1: {
    plot: "[@container_split_(min-width:22rem)]:flex-row [@container_split_(min-width:22rem)]:items-start [@container_split_(min-width:22rem)]:gap-5",
    legend:
      "[@container_split_(min-width:22rem)]:w-fit [@container_split_(min-width:22rem)]:min-w-[12rem] [@container_split_(min-width:22rem)]:self-start",
  },
  2: {
    plot: "[@container_split_(min-width:46rem)]:flex-row [@container_split_(min-width:46rem)]:items-start [@container_split_(min-width:46rem)]:justify-center [@container_split_(min-width:46rem)]:gap-5",
    legend:
      "[@container_split_(min-width:46rem)]:w-fit [@container_split_(min-width:46rem)]:min-w-[12rem] [@container_split_(min-width:46rem)]:self-start",
  },
  3: {
    plot: "[@container_split_(min-width:72rem)]:flex-row [@container_split_(min-width:72rem)]:items-start [@container_split_(min-width:72rem)]:justify-center [@container_split_(min-width:72rem)]:gap-5",
    legend:
      "[@container_split_(min-width:72rem)]:w-fit [@container_split_(min-width:72rem)]:min-w-[12rem] [@container_split_(min-width:72rem)]:self-start",
  },
};
/** One half's padding: a column's gutter beside the rule once side by side. */
const HALF =
  "min-w-0 pt-2 [@container_split_(min-width:44rem)]:px-4 [@container_split_(min-width:44rem)]:py-2 [@container_split_(min-width:44rem)]:first:pl-0 [@container_split_(min-width:44rem)]:last:pr-0";
/** A half not picked in the tabs: out of sight on a narrow card, still mounted for a wide one. */
const UNPICKED = "hidden [@container_split_(min-width:44rem)]:block";
/** Below 44rem the legend keeps seven rows' room, so switching tabs moves nothing below. */
const LEGEND_ROOM =
  "min-h-[12.25rem] content-start [@container_split_(min-width:44rem)]:min-h-0";

/**
 * How the worth splits, as up to three donuts, from the general to the specific: by kind, by
 * sector, and by holding (Bitcoin, Ether, Altcoins and the rest, at most seven slices). Each
 * half shows only with two slices or more; with none there is no card. While the first
 * sector lookup runs, By sector keeps its place with a grey ring. Slices of 9% or more carry
 * their %; the legend beside each donut is its accessible version (its mark, name, %, and the
 * amount for screen readers). On hover or tap, the centre shows the slice's mark (UX review
 * feedback-2 §3–§5, charts UX spec §2).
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
  const [picked, setPicked] = useState(rememberedTab);
  const kinds = kindSlices(overview);
  const sectorName = (key: SectorKey) => t(`investments.sectors.${key}`);
  const sectors = sectorSlices(overview, sectorName);
  const holdings = holdingSlices(overview);
  const more = (list: string, count: number) =>
    t("investments.kpi.leftOut.more", { list, count });
  const symbolOf = new Map(
    overview.groups
      .flatMap((g) => g.lines)
      .map((l) => [l.instrument.id, l.instrument.symbol]),
  );

  const halves: { key: HalfKey; title: string; body: ReactNode }[] = [];
  if (kinds.length >= 2)
    halves.push({
      key: "kind",
      title: t("investments.split.byKind"),
      body: (
        <Donut
          slices={kinds}
          nameOf={(s) => t(`investments.kinds.${s.key}`)}
          overview={overview}
        />
      ),
    });
  if (
    sectorsShown(sectors) ||
    (sectorsPending(overview) && !sectors.some((s) => s.key !== "unknown"))
  )
    halves.push({
      key: "sector",
      title: t("investments.split.bySector"),
      body: sectorsShown(sectors) ? (
        <Donut
          slices={sectors}
          nameOf={(s) =>
            s.group
              ? t("investments.split.other", { count: s.count })
              : sectorName(s.key as SectorKey)
          }
          titleOf={(s) =>
            s.sectors
              ? symbolList(s.sectors.map(sectorName), more)
              : s.instrumentIds
                ? t("investments.split.unknownTip", {
                    symbols: symbolList(
                      s.instrumentIds.flatMap((id) => symbolOf.get(id) ?? []),
                      more,
                    ),
                  })
                : s.key === "bonds_cash"
                  ? t("investments.split.bondsCashTip")
                  : undefined
          }
          overview={overview}
        />
      ) : (
        <LookingUp />
      ),
    });
  if (holdings.length >= 2)
    halves.push({
      key: "holding",
      title: t("investments.split.byHolding"),
      body: (
        <Donut
          slices={holdings}
          nameOf={(s) =>
            s.group
              ? t(`investments.split.${s.group}`, { count: s.count })
              : s.name
          }
          titleOf={(s) => (s.symbols ? symbolList(s.symbols, more) : undefined)}
          overview={overview}
        />
      ),
    });
  // A placeholder alone is no split.
  if (!halves.some((h) => h.key !== "sector" || sectorsShown(sectors)))
    return null;

  const count = halves.length;
  const tabbed = count >= 2;
  const current = halves.find((h) => h.key === picked)?.key ?? halves[0]!.key;
  const pick = (key: string) => {
    const half = key.replace(/^split-/, "") as HalfKey;
    setPicked(half);
    try {
      localStorage.setItem(TAB_STORE, half);
    } catch {
      // Not remembered: the choice still holds on this page.
    }
  };

  return (
    <Card
      as="section"
      aria-labelledby={headingId}
      className={`[container:split/inline-size] ${className}`}
    >
      <SectionHeader titleId={headingId} title={t("investments.split.title")} />
      {tabbed && (
        <div className="mt-2 [@container_split_(min-width:44rem)]:hidden">
          <Tabs
            label={t("investments.split.tabs")}
            value={tabKey(current)}
            onChange={pick}
            tabs={halves.map((h) => {
              const Icon = TAB_ICON[h.key];
              return {
                key: tabKey(h.key),
                label: t(`investments.split.tab.${h.key}`),
                icon: <Icon aria-hidden="true" className="h-4 w-4" />,
              };
            })}
          />
        </div>
      )}
      <LayoutContext.Provider value={{ count, tabbed }}>
        <div className={`mt-2 ${COLUMNS[count]}`}>
          {halves.map((h) => (
            <Half
              key={h.key}
              tab={tabbed ? tabKey(h.key) : undefined}
              title={h.title}
              tabbed={tabbed}
              className={tabbed && h.key !== current ? UNPICKED : ""}
            >
              {h.body}
            </Half>
          ))}
        </div>
      </LayoutContext.Provider>
    </Card>
  );
}

/** How many halves the card shows, and whether tabs pick one: what each half lays out by. */
const LayoutContext = createContext({ count: 1, tabbed: false });

/**
 * A half: its title, then its donut and legend (or the sector lookup's placeholder). Behind
 * tabs it is its `tab`'s panel, named by the tab, as Expenses' and Children's are; alone, its
 * title names it.
 */
function Half({
  tab,
  title,
  tabbed,
  className,
  children,
}: {
  tab?: string;
  title: string;
  tabbed: boolean;
  className: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      {...(tab
        ? {
            id: tabPanelId(tab),
            role: "tabpanel",
            "aria-labelledby": tabId(tab),
          }
        : { "aria-labelledby": titleId })}
      className={`${HALF} ${className}`}
    >
      {/* Behind tabs the tab names the half: its title is for screen readers there. */}
      <h3
        id={titleId}
        className={`mb-3 text-sm font-medium text-text-muted ${
          tabbed
            ? "sr-only [@container_split_(min-width:44rem)]:not-sr-only"
            : ""
        }`}
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

/** By sector while the first lookup runs: a grey ring in the donut's place, and why. */
function LookingUp() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-4">
      <svg aria-hidden="true" viewBox="0 0 100 100" className="size-40">
        <circle
          cx={50}
          cy={50}
          r={38}
          strokeWidth={20}
          className="fill-none stroke-border"
        />
      </svg>
      <p className="text-sm text-text-muted">
        {t("investments.split.lookingUp")}
      </p>
    </div>
  );
}

/**
 * A slice's mark: its holding's logo, its group's mark, or its kind's or sector's icon badge.
 * 20px in the legend, 40px in the donut's centre.
 */
function Mark({ slice, size }: { slice: Slice; size: "xs" | "lg" }) {
  if (slice.group) return <GroupLogo group={slice.group} size={size} />;
  if (slice.instrument)
    return <InstrumentLogo instrument={slice.instrument} size={size} />;
  if (slice.icon)
    return <IconBadge icon={slice.icon} tint={slice.tint} size={size} />;
  return <span className={size === "xs" ? "block size-5" : "block size-10"} />;
}

function Donut({
  slices,
  nameOf,
  titleOf = () => undefined,
  overview,
}: {
  slices: Slice[];
  nameOf: (s: Slice) => string;
  /** A legend row's title, when it says more than the name (a group's members, a tip). */
  titleOf?: (s: Slice) => string | undefined;
  overview: Overview;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { count, tabbed } = useContext(LayoutContext);
  const [active, setActive] = useState<number | null>(null);
  // The centre keeps the last mark while it fades out.
  const [marked, setMarked] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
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
  const mark = marked !== null ? slices[marked] : undefined;
  const beside = BESIDE[count]!;

  return (
    <div
      ref={root}
      className={`flex flex-col items-center gap-4 ${beside.plot}`}
    >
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
        <div
          aria-hidden="true"
          data-testid="donut-centre"
          className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-fast motion-reduce:transition-none ${
            active !== null ? "opacity-100" : "opacity-0"
          }`}
        >
          {mark && <Mark slice={mark} size="lg" />}
        </div>
      </div>
      {/* The name takes the slack: under its donut the legend is wider than its content, and
          spread over every column it would push the swatches away from the names. Beside the
          donut the list is only as wide as its content (w-fit), so 1fr is the name's own
          width there. */}
      <ul
        className={`grid w-full max-w-[22rem] grid-cols-[auto_auto_minmax(0,1fr)_auto] gap-x-2 self-center ${
          tabbed ? LEGEND_ROOM : ""
        } ${beside.legend}`}
      >
        {slices.map((s, i) => {
          const name = nameOf(s);
          return (
            <li
              key={s.key}
              {...hover(i)}
              className={`-mx-1.5 grid h-7 grid-cols-subgrid items-center gap-x-2 rounded-md px-1.5 text-sm transition-colors col-span-full ${
                active === i ? "bg-surface-subtle" : ""
              }`}
            >
              <span
                aria-hidden="true"
                className={`size-2.5 rounded-full ${s.swatch}`}
              />
              <Mark slice={s} size="xs" />
              <span title={titleOf(s) ?? name} className="truncate text-text">
                {name}
              </span>
              <span className="pl-4 text-right font-medium tabular-nums">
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
  );
}

/**
 * The card's outline while the overview loads: three donuts and their legends side by side
 * from 44rem of the card's width; below, one, under a tab strip.
 */
export function SplitDonutsSkeleton() {
  return (
    <Card aria-hidden="true" className="[container:split/inline-size]">
      <Skeleton className="h-5 w-16" />
      <Skeleton className="mt-4 h-9 [@container_split_(min-width:44rem)]:hidden" />
      <div className="mt-4 grid grid-cols-1 gap-6 [@container_split_(min-width:44rem)]:grid-cols-3 [@container_split_(min-width:44rem)]:gap-4">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className={`flex-col items-center gap-3 ${
              i === 0
                ? "flex"
                : "hidden [@container_split_(min-width:44rem)]:flex"
            }`}
          >
            <Skeleton className="size-40 rounded-full" />
            <div className="flex w-full max-w-[22rem] flex-col gap-2">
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
