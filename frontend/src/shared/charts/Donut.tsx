import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { arcAngles, labelAt, sector, sliceLabel } from "./donutGeometry";

/** A slice of a donut and its legend row. */
export type DonutSlice = {
  key: string;
  value: string;
  /** Its share of the whole, in percent units ("47.0002"). */
  pct: string;
  fill: string;
  swatch: string;
  /** The ink of its % label, drawn on `fill` (`CHART_INK`). */
  ink: string;
};

/**
 * How many donuts share the card, and whether tabs pick one: what each donut lays out by. A
 * card holding one donut alone needs no provider.
 */
export const DonutLayout = createContext({ count: 1, tabbed: false });

type Beside = { plot: string; legend: string };

/**
 * A donut alone in its card, by its rows' figures: with one, the legend goes beside it from
 * 22rem of the card; with two (a % and an amount) it needs 30rem, or the names are cut to
 * nothing beside the donut.
 */
const BESIDE_ALONE: Record<1 | 2, Beside> = {
  1: {
    plot: "[@container_split_(min-width:22rem)]:flex-row [@container_split_(min-width:22rem)]:items-start [@container_split_(min-width:22rem)]:gap-5",
    legend:
      "[@container_split_(min-width:22rem)]:w-fit [@container_split_(min-width:22rem)]:min-w-[12rem] [@container_split_(min-width:22rem)]:self-start",
  },
  2: {
    plot: "[@container_split_(min-width:30rem)]:flex-row [@container_split_(min-width:30rem)]:items-start [@container_split_(min-width:30rem)]:gap-5",
    legend:
      "[@container_split_(min-width:30rem)]:w-fit [@container_split_(min-width:30rem)]:min-w-[12rem] [@container_split_(min-width:30rem)]:self-start",
  },
};

/**
 * Legends beside their donuts once every donut has room (72rem of the card with three, 46rem
 * with two; one alone, `BESIDE_ALONE`), by the card's own width: the card is
 * `[container:split/inline-size]`. Literal strings, so Tailwind finds every class.
 */
const BESIDE: Record<2 | 3, Beside> = {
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
/** Below 44rem, behind tabs, the legend keeps seven rows' room, so switching tabs moves nothing below. */
const LEGEND_ROOM =
  "min-h-[12.25rem] content-start [@container_split_(min-width:44rem)]:min-h-0";

/**
 * The legend's columns: swatch, mark, name (taking the slack), then one or two figures.
 * Literal strings, so Tailwind finds every class.
 */
const LEGEND_COLUMNS: Record<1 | 2, string> = {
  1: "grid-cols-[auto_auto_minmax(0,1fr)_auto]",
  2: "grid-cols-[auto_auto_minmax(0,1fr)_auto_auto]",
};

/** A legend row's frame: a row of the legend's subgrid. Rows passed in `after` take it too. */
export const LEGEND_ROW =
  "-mx-1.5 grid h-7 grid-cols-subgrid items-center gap-x-2 rounded-md px-1.5 text-sm";
/** A figure's cell in a legend row: the first keeps its distance from the name. */
export const FIGURE = "text-right font-medium tabular-nums";
const FIGURE_GAP = ["pl-4", "pl-3"] as const;

/**
 * A donut and its legend. The ring shows with two slices or more; the legend always, as the
 * accessible version (its mark, name and figures). Slices of 9% or more carry their %. On
 * hover (a mouse) or tap, the other slices dim, the row lights up, and the centre shows the
 * slice's mark; a tap anywhere else clears it. `after` holds rows that are not slices (a
 * figure left out of the ring), in the legend's grid but never hoverable.
 */
export function Donut<S extends DonutSlice>({
  slices,
  nameOf,
  titleOf = () => undefined,
  markOf,
  figures,
  after,
  figureColumns,
  locale,
}: {
  slices: S[];
  nameOf: (s: S) => string;
  /** A legend row's title, when it says more than the name (a group's members, a tip). */
  titleOf?: (s: S) => string | undefined;
  /** A slice's mark: 20px (`xs`) in the legend, 40px (`lg`) in the donut's centre. */
  markOf: (s: S, size: "xs" | "lg") => ReactNode;
  /** A row's right-aligned figures: one or two cells, the same count on every row. */
  figures: (s: S) => ReactNode[];
  after?: ReactNode;
  /** How many figures a row has, when there may be no slice to tell (only `after` rows). */
  figureColumns?: 1 | 2;
  /** The household's locale, for the % drawn on the slices. */
  locale: string;
}) {
  const { count, tabbed } = useContext(DonutLayout);
  const [active, setActive] = useState<number | null>(null);
  // The centre keeps the last mark while it fades out.
  const [marked, setMarked] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const angles = arcAngles(slices.map((s) => s.value));
  const columns =
    figureColumns ?? (slices[0] && figures(slices[0]).length === 2 ? 2 : 1);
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

  // Pointer only: every figure is in the legend.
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
  const beside =
    count === 2 || count === 3 ? BESIDE[count] : BESIDE_ALONE[columns];

  return (
    <div
      ref={root}
      className={`flex flex-col items-center gap-4 ${beside.plot}`}
    >
      {slices.length >= 2 && (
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
            {mark && markOf(mark, "lg")}
          </div>
        </div>
      )}
      {/* The name takes the slack: under its donut the legend is wider than its content, and
          spread over every column it would push the swatches away from the names. Beside the
          donut the list is only as wide as its content (w-fit), so 1fr is the name's own
          width there. */}
      <ul
        className={`grid w-full max-w-[22rem] ${LEGEND_COLUMNS[columns]} gap-x-2 self-center ${
          tabbed ? LEGEND_ROOM : ""
        } ${beside.legend}`}
      >
        {slices.map((s, i) => {
          const name = nameOf(s);
          return (
            <li
              key={s.key}
              {...hover(i)}
              className={`${LEGEND_ROW} transition-colors col-span-full ${
                active === i ? "bg-surface-subtle" : ""
              }`}
            >
              <span
                aria-hidden="true"
                className={`size-2.5 rounded-full ${s.swatch}`}
              />
              {markOf(s, "xs")}
              <span title={titleOf(s) ?? name} className="truncate text-text">
                {name}
              </span>
              {figures(s).map((figure, j) => (
                <span
                  key={j}
                  className={`${FIGURE_GAP[j === 0 ? 0 : 1]} ${FIGURE}`}
                >
                  {figure}
                </span>
              ))}
            </li>
          );
        })}
        {after}
      </ul>
    </div>
  );
}
