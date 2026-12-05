import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { axisMoney, niceMax } from "@/features/expenses/overview/chartData";
import { monthName } from "@/features/expenses/overview/labels";
import { monthLabel } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import {
  abs,
  compare,
  fromUnits,
  ratio,
  sign,
  toUnits,
} from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { useElementWidth } from "@/shared/useElementWidth";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { TrackerFigures } from "./api";

const FALLBACK_W = 720; // until the plot has been measured (and in jsdom)
const TOP = 24;
/** Room for the slot labels (and a second line: the year, or "so far") under the plot. */
const LABELS = 32;
const RADIUS = 4;
/** Under this slot width, month initials instead of the 3-letter names. */
const INITIALS_SLOT = 32;
/** A generous width per character of a 12px sub-label, and the room kept between two. */
const SUB_CHAR_W = 7;
const SUB_GAP = 6;
/** Past this distance from the right edge, the tooltip sits left of the pointer. */
const TIP_ROOM = 160;
/** From this size the axis's money is compact ("€400k"). */
const COMPACT_FROM = "100000";

type Side = "in" | "out";
type Slot = TrackerFigures["series"][number];

/** The sides a tracker's kind draws: money in, money out, or both. */
export const sidesOf = (kind: TrackerFigures["kind"]): Side[] =>
  kind === "both" ? ["in", "out"] : kind === "in" ? ["in"] : ["out"];

const valueOf = (s: Slot, side: Side) =>
  side === "in" ? s.money_in : s.money_out;

/** Whether the period has anything to draw: a slot with money on a side the kind shows. */
export const hasBars = (f: TrackerFigures) =>
  f.series.some((s) =>
    sidesOf(f.kind).some((side) => sign(valueOf(s, side)) !== 0),
  );

const FILL: Record<Side, string> = { in: "fill-chart-3", out: "fill-chart-1" };

/**
 * A bar with its corners rounded at the data end only: the top for a bar above zero, the
 * bottom for one hanging below it. The end at the zero line stays square.
 */
function bar(x: number, y: number, w: number, h: number, down: boolean) {
  const r = Math.min(RADIUS, h, w / 2);
  if (!down)
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  return `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
}

type Props = {
  figures: TrackerFigures;
  /** The tracker's name, for the sr-only table's caption. */
  name: string;
  /** The household's base currency: every figure is in it. */
  currency: string;
  /** The running month, "YYYY-MM": its bars (or its year's) are "so far". */
  currentMonth: string;
};

/**
 * A tracker's figures by month (a year, or All time within 24 months) or by year (UX §2.3):
 * money in in chart-3 and money out in chart-1 for every kind, side by side for "both". The
 * plot keeps one height whatever the data; a negative slot (refunds over spending) hangs
 * below a zero line. Hover or tap gives a slot's figures; the chart itself picks nothing and
 * is no tab stop. Assistive tech gets an sr-only table instead of the drawing.
 */
export function TrackerChart(props: Props) {
  const { figures } = props;
  const { t } = useTranslation();
  const plotH = useMediaQuery("(min-width: 1800px)") ? 240 : 200;
  const sides = sidesOf(figures.kind);
  if (!hasBars(figures))
    return (
      <p
        className="grid place-items-center px-4 text-center text-sm text-text-muted"
        style={{ height: TOP + plotH + LABELS }}
      >
        {figures.period !== "all"
          ? t("trackers.chart.empty", { period: figures.period })
          : figures.years.length === 0 && figures.undated > 0
            ? t("trackers.chart.allUndated")
            : t("trackers.chart.emptyAll")}
      </p>
    );
  return <Plot {...props} sides={sides} plotH={plotH} />;
}

function Plot({
  figures,
  name,
  currency,
  currentMonth,
  sides,
  plotH,
}: Props & { sides: Side[]; plotH: number }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [hidden] = useHideAmounts();
  const [measure, measured] = useElementWidth<HTMLDivElement>();
  const box = useRef<HTMLDivElement | null>(null);
  // Stable, so React doesn't detach and re-attach it on every render.
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      measure(el);
      box.current = el;
    },
    [measure],
  );
  const [active, setActive] = useState<{
    index: number;
    x: number;
    y: number;
  } | null>(null);

  const series = figures.series;
  const monthly = figures.granularity === "month";
  const W = measured && measured > 0 ? measured : FALLBACK_W;
  const BASE = TOP + plotH;
  const H = BASE + LABELS;
  const slot = W / Math.max(series.length, 1);
  const both = sides.length === 2;
  const barW = both
    ? Math.max(3, Math.min(16, (slot - 2 - 8) / 2))
    : Math.max(3, Math.min(24, slot - 12));
  const initials = slot < INITIALS_SLOT;

  // From min(0, lowest) to max(0, highest), each end rounded to a readable figure.
  const values = series.flatMap((s) => sides.map((side) => valueOf(s, side)));
  const highest = values.reduce((a, b) => (compare(b, a) > 0 ? b : a), "0");
  const lowest = values.reduce((a, b) => (compare(b, a) < 0 ? b : a), "0");
  const topU = sign(highest) > 0 ? toUnits(niceMax(highest)) : 0n;
  const bottomU = sign(lowest) < 0 ? -toUnits(niceMax(abs(lowest))) : 0n;
  const spanU = topU - bottomU;
  const yOf = (u: bigint) =>
    TOP + ratio(fromUnits(topU - u), fromUnits(spanU)) * plotH;
  const zeroY = yOf(0n);
  const negative = bottomU < 0n;
  const halfU = topU / 2n;

  const compact =
    compare(fromUnits(topU), COMPACT_FROM) >= 0 ||
    compare(fromUnits(-bottomU), COMPACT_FROM) >= 0;
  const axis = axisMoney(locale, currency, { compact });
  const money = (v: string, signed = false) =>
    hidden
      ? t("common.amountHidden")
      : formatMoney(v, currency, locale, {
          signDisplay: signed ? "exceptZero" : "auto",
        });

  const thisYear = currentMonth.slice(0, 4);
  const running = (s: Slot) =>
    monthly ? s.slot === currentMonth : s.slot === thisYear;
  const future = (s: Slot) => monthly && s.slot > currentMonth;
  const titleOf = (s: Slot) => (monthly ? monthLabel(s.slot, vocab) : s.slot);
  const narrow = new Intl.DateTimeFormat(vocab, {
    month: "narrow",
    timeZone: "UTC",
  });
  const label = (s: Slot) =>
    !monthly
      ? s.slot
      : initials
        ? narrow.format(
            new Date(
              Date.UTC(Number(s.slot.slice(0, 4)), Number(s.slot.slice(5)) - 1),
            ),
          )
        : monthName(s.slot, vocab, "short");
  // The second line: "so far" under the running slot; on All time by month, the year under
  // every January and the first slot. Slots can be narrower than the words, so a line that
  // would run into one already placed is left out: "so far" first, then the Januaries, then
  // the first slot's year (Dec's "2024" beside Jan's "2025" read as one blob).
  const subLabels: (string | null)[] = series.map(() => null);
  const wanted = series
    .flatMap((s, i) =>
      running(s)
        ? [{ i, text: t("trackers.chart.soFar"), rank: 0 }]
        : monthly && figures.period === "all" && s.slot.endsWith("-01")
          ? [{ i, text: s.slot.slice(0, 4), rank: 1 }]
          : monthly && figures.period === "all" && i === 0
            ? [{ i, text: s.slot.slice(0, 4), rank: 2 }]
            : [],
    )
    .sort((a, b) => a.rank - b.rank);
  const placed: [number, number][] = [];
  for (const w of wanted) {
    const mid = w.i * slot + slot / 2;
    const half = (w.text.length * SUB_CHAR_W + SUB_GAP) / 2;
    if (placed.some(([l, r]) => mid - half < r && mid + half > l)) continue;
    placed.push([mid - half, mid + half]);
    subLabels[w.i] = w.text;
  }
  const sideLabel = (side: Side) =>
    both
      ? t(`trackers.chart.${side}`)
      : t(side === "in" ? "trackers.figures.earned" : "trackers.figures.spent");

  // A tap shows a slot's figures; a tap anywhere else hides them.
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // The tooltip follows the pointer within the slot it is over.
  const point = (index: number) => (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    setActive({ index, x: e.clientX - r.left, y: e.clientY - r.top });
  };

  const ticks = [
    ...(topU > 0n ? [{ u: topU }, { u: halfU }] : []),
    { u: 0n },
    ...(negative ? [{ u: bottomU }] : []),
  ];
  const axisColumn = (
    <div
      className="relative mt-6 w-14 shrink-0 text-right text-xs tabular-nums text-text-muted"
      style={{ height: plotH }}
    >
      {ticks.map(({ u }) => (
        <span
          key={String(u)}
          className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
          style={{ top: yOf(u) - TOP }}
        >
          <Sensitive>{axis(fromUnits(u))}</Sensitive>
        </span>
      ))}
    </div>
  );

  const tip = active && series[active.index];
  return (
    <>
      <div aria-hidden="true" className="flex gap-3">
        {axisColumn}
        <div ref={setBox} className="relative min-w-0 flex-1">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width={W}
            height={H}
            aria-hidden="true"
            className="block max-w-full overflow-visible"
          >
            {/* Each slot answers the pointer and tints on hover; everything drawn over it
                lets the pointer through. */}
            {series.map((s, i) => (
              <rect
                key={s.slot}
                data-slot={s.slot}
                x={i * slot + 1}
                y={TOP - 8}
                width={Math.max(slot - 2, 0)}
                height={BASE - TOP + 8}
                rx={RADIUS}
                fill="transparent"
                className="transition-colors hover:fill-surface-subtle"
                onPointerMove={point(i)}
                onPointerDown={point(i)}
                onPointerLeave={(e) => {
                  // A tap's tooltip stays until a tap elsewhere.
                  if (e.pointerType !== "touch") setActive(null);
                }}
              />
            ))}
            {[
              ...(topU > 0n ? [topU, halfU] : []),
              ...(negative ? [bottomU] : []),
            ].map((u) => (
              <line
                key={String(u)}
                pointerEvents="none"
                x1={0}
                x2={W}
                y1={yOf(u)}
                y2={yOf(u)}
                strokeWidth={1}
                strokeDasharray="2 3"
                className="stroke-border"
              />
            ))}
            {negative && (
              <line
                data-zero-line
                pointerEvents="none"
                x1={0}
                x2={W}
                y1={zeroY}
                y2={zeroY}
                strokeWidth={1}
                className="stroke-border-strong"
              />
            )}
            {series.map((s, i) => {
              const pair = both ? 2 * barW + 2 : barW;
              const start = i * slot + (slot - pair) / 2;
              return sides.map((side, j) => {
                const v = valueOf(s, side);
                // A slot with nothing on this side draws nothing.
                if (sign(v) === 0) return null;
                const down = sign(v) < 0;
                const y = yOf(toUnits(v));
                const h = Math.max(Math.abs(y - zeroY), 2);
                const top = down ? zeroY : zeroY - h;
                const x = start + j * (barW + 2);
                return (
                  <g
                    key={`${s.slot}-${side}`}
                    data-bar={s.slot}
                    data-side={side}
                    data-negative={down}
                    data-top={top}
                    pointerEvents="none"
                    className={running(s) ? "opacity-60" : undefined}
                  >
                    <path
                      d={bar(x, top, barW, h, down)}
                      className={FILL[side]}
                    />
                  </g>
                );
              });
            })}
            {series.map((s, i) => {
              const sub = subLabels[i];
              const tone = future(s) ? "fill-text-muted/60" : "fill-text-muted";
              return (
                <g key={s.slot} pointerEvents="none">
                  <text
                    x={i * slot + slot / 2}
                    y={BASE + 16}
                    textAnchor="middle"
                    fontSize={12}
                    className={tone}
                  >
                    {label(s)}
                  </text>
                  {sub && (
                    <text
                      x={i * slot + slot / 2}
                      y={BASE + 30}
                      textAnchor="middle"
                      fontSize={12}
                      className={tone}
                    >
                      {sub}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {active && tip && (
            <div
              data-testid="tracker-tip"
              className="pointer-events-none absolute z-20 w-max rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md"
              style={{
                top: Math.min(Math.max(active.y - 40, 0), BASE - 72),
                ...(active.x > W - TIP_ROOM
                  ? { right: W - active.x + 12 }
                  : { left: active.x + 12 }),
              }}
            >
              <div className="font-medium text-text">
                {running(tip)
                  ? `${titleOf(tip)} · ${t("trackers.chart.soFar")}`
                  : titleOf(tip)}
              </div>
              <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
                {sides.map((side) => (
                  <div key={side} className="contents">
                    <dt className="flex items-center gap-1.5 text-text-muted">
                      {both && (
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-sm ${side === "in" ? "bg-chart-3" : "bg-chart-1"}`}
                        />
                      )}
                      {sideLabel(side)}
                    </dt>
                    <dd className="text-right font-medium text-text">
                      {money(valueOf(tip, side))}
                    </dd>
                  </div>
                ))}
                {both && (
                  <div className="contents">
                    <dt className="text-text-muted">
                      {t("trackers.chart.result")}
                    </dt>
                    <dd className="text-right font-medium text-text">
                      {money(
                        fromUnits(
                          toUnits(tip.money_in) - toUnits(tip.money_out),
                        ),
                        true,
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>
      </div>
      {/* A table ignores sr-only's 1px width: wrapped, it can't widen a phone's page. */}
      <div className="sr-only">
        <table>
          <caption>
            {t(`trackers.chart.caption_${figures.granularity}`, {
              name,
              period:
                figures.period === "all"
                  ? t("trackers.chart.all")
                  : figures.period,
            })}
          </caption>
          <thead>
            <tr>
              <th scope="col">
                {t(
                  monthly
                    ? "trackers.chart.month"
                    : "trackers.chart.yearColumn",
                )}
              </th>
              {sides.map((side) => (
                <th key={side} scope="col">
                  {sideLabel(side)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {series.map((s) => (
              <tr key={s.slot}>
                <th scope="row">
                  {running(s)
                    ? `${titleOf(s)}, ${t("trackers.chart.soFar")}`
                    : titleOf(s)}
                </th>
                {sides.map((side) => (
                  <td key={side}>
                    <Sensitive>
                      {formatMoney(valueOf(s, side), currency, locale)}
                    </Sensitive>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
