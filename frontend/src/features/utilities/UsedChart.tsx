import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { niceMax } from "@/features/expenses/overview/chartData";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { compare, fromUnits, ratio, sign, toUnits } from "@/shared/decimal";
import { displayLocale } from "@/shared/format";
import { useElementWidth } from "@/shared/useElementWidth";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import type { UtilityOut } from "./api";
import { formatQuantity } from "./quantity";
import {
  ACROSS_TABLE,
  ACROSS_TABLE_STYLE,
  ACROSS_TOTALS_RULE,
  ACROSS_WRAPPER,
  AcrossColgroup,
} from "./across";

const FALLBACK_W = 720; // until the plot has been measured (and in jsdom)
const TOP = 24;
/** Room for the month names under the baseline. */
const LABELS = 32;
/** A bar is at most this wide; the rest of its slot is air. */
const BAR = 24;
/** Last year's tick reaches this far past the bar on each side. */
const TICK_OVERHANG = 4;
/** Under this slot width, month initials instead of the 3-letter names. */
const INITIALS_SLOT = 32;
/** Past this distance from the right edge, the tooltip sits left of the pointer. */
const TIP_ROOM = 160;
const RADIUS = 4;

type Props = {
  utility: UtilityOut;
  /** The same utility a year earlier, for the ticks; undefined while unknown or out of range. */
  previousYear: UtilityOut | undefined;
  year: number;
  /** The summary's month: its slot stays tinted. */
  month: string;
  /** The running month: later ones are still to come. */
  currentMonth: string;
  /**
   * The wide tier: the chart is laid out on the months-across table's own grid (`across.tsx`,
   * UX §5.3), so each bar sits over its month, the y axis takes the label column and the
   * legend the totals'.
   */
  aligned: boolean;
};

/**
 * "Used" (UX §5, owner's choice 1): a bar per month for the shown year, and last year's value
 * for that month as a short muted tick across it, on one scale from 0, so each bar reads as
 * higher or lower than the same month a year before. A zero is a 2px stub; no reading draws
 * nothing. Hovering or tapping a month gives both years' readings; the chart picks nothing
 * (the band's switcher and the table's month headers do), and the summary's month stays
 * tinted. No money anywhere, so Hide amounts leaves it as it is. The drawing is hidden from
 * assistive tech: an sr-only table carries the same readings.
 */
export function UsedChart(props: Props) {
  const { utility, previousYear, year, aligned } = props;
  const { t } = useTranslation();
  const headingId = useId();
  const plotH = useMediaQuery("(min-width: 1800px)") ? 240 : 200;
  const current = utility.months.map((m) => m.consumption);
  const before = Array.from({ length: 12 }, (_, i) => {
    const mm = String(i + 1).padStart(2, "0");
    return (
      previousYear?.months.find((m) => m.month === `${year - 1}-${mm}`)
        ?.consumption ?? null
    );
  });
  const hasBefore = before.some((v) => v !== null);
  const drawn = hasBefore || current.some((v) => v !== null);
  const legend = drawn && hasBefore && (
    <Legend year={year} place={aligned ? "column" : "header"} />
  );

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} flex flex-1 flex-col gap-4 ${
        // Aligned, the plot runs edge to edge like the table under it; only the title is inset.
        aligned ? "py-4 sm:py-5" : CARD_PADDING
      }`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("utilities.chart.title")}
        actions={aligned ? undefined : legend}
        className={aligned ? "px-4 sm:px-5" : ""}
      />
      {drawn ? (
        <Plot
          {...props}
          current={current}
          before={before}
          hasBefore={hasBefore}
          plotH={plotH}
          legend={aligned ? legend : null}
        />
      ) : (
        <p
          className="grid place-items-center px-4 text-center text-sm text-text-muted"
          style={{ height: TOP + plotH + LABELS }}
        >
          {t("utilities.chart.empty")}
        </p>
      )}
    </section>
  );
}

/** ■ 2026 (the bars), — 2025 (the ticks): in the header, or stacked in the wide tier's column. */
function Legend({ year, place }: { year: number; place: "header" | "column" }) {
  return (
    <div
      data-testid="used-legend"
      data-place={place}
      aria-hidden="true"
      className={`flex text-xs text-text-muted ${
        place === "column" ? "flex-col gap-1.5" : "items-center gap-4"
      }`}
    >
      <span className="flex items-center gap-1.5">
        <Swatch of="bar" />
        {year}
      </span>
      <span className="flex items-center gap-1.5">
        <Swatch of="tick" />
        {year - 1}
      </span>
    </div>
  );
}

/** The legend's and the tooltip's key: a square for the bars, a 2px line for the ticks. */
function Swatch({ of }: { of: "bar" | "tick" }) {
  return (
    <span
      data-swatch={of}
      className={
        of === "bar"
          ? "h-2.5 w-2.5 shrink-0 bg-chart-1"
          : "h-0.5 w-3 shrink-0 bg-text-muted"
      }
    />
  );
}

function Plot({
  utility,
  year,
  month,
  currentMonth,
  aligned,
  current,
  before,
  hasBefore,
  plotH,
  legend,
}: Props & {
  current: (string | null)[];
  before: (string | null)[];
  hasBefore: boolean;
  plotH: number;
  legend: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const unit = utility.unit ?? "";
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

  const W = measured && measured > 0 ? measured : FALLBACK_W;
  const BASE = TOP + plotH;
  const H = BASE + LABELS;
  const slot = W / 12;
  const barW = Math.max(Math.min(BAR, slot - 12), 4);
  const initials = slot < INITIALS_SLOT;

  // One scale over both years, from 0 to a round maximum; all zeros still get a scale.
  const values = [...current, ...before].filter((v): v is string => v !== null);
  const tallest = values.reduce((a, b) => (compare(b, a) > 0 ? b : a), "0");
  const max = sign(tallest) > 0 ? niceMax(tallest) : "1";
  const half = fromUnits(toUnits(max) / 2n);
  const heightOf = (v: string) => ratio(v, max) * plotH;
  const yOf = (v: string) => BASE - heightOf(v);
  const quantity = (v: string | null) =>
    v === null
      ? "—"
      : t("utilities.chart.value", { value: formatQuantity(v, locale), unit });
  const monthOf = (i: number) => `${year}-${String(i + 1).padStart(2, "0")}`;
  const narrow = new Intl.DateTimeFormat(vocab, {
    month: "narrow",
    timeZone: "UTC",
  });

  // A tap shows a month's readings; a tap anywhere else hides them.
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // The tooltip follows the pointer within the month it is over.
  const point = (index: number) => (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    setActive({ index, x: e.clientX - r.left, y: e.clientY - r.top });
  };

  // The y axis: 0, half and the top of the scale, the unit above them.
  const axis = (
    <div
      className={`relative mt-6 text-right text-xs tabular-nums text-text-muted ${
        aligned ? "" : "w-14 shrink-0"
      }`}
      style={{ height: plotH }}
    >
      <span
        className={`absolute bottom-full mb-2 truncate ${aligned ? "left-4 right-3 sm:left-5" : "inset-x-0"}`}
        title={unit}
      >
        {unit}
      </span>
      {[
        { v: max, top: 0 },
        { v: half, top: plotH / 2 },
        { v: "0", top: plotH },
      ].map((l) => (
        <span
          key={l.top}
          className={`absolute -translate-y-1/2 whitespace-nowrap ${aligned ? "right-3" : "right-0"}`}
          style={{ top: l.top }}
        >
          {formatQuantity(l.v, locale)}
        </span>
      ))}
    </div>
  );
  const area = (
    <div ref={setBox} className="relative min-w-0 flex-1">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        aria-hidden="true"
        className="block max-w-full overflow-visible"
      >
        {/* Each month's whole slot answers the pointer and tints on hover; the summary's
            month stays tinted. Everything drawn over it lets the pointer through. */}
        {current.map((_, i) => {
          const m = monthOf(i);
          return (
            <rect
              key={m}
              data-slot={m}
              x={i * slot + 1}
              y={TOP - 8}
              width={Math.max(slot - 2, 0)}
              height={BASE - TOP + 8}
              rx={RADIUS}
              fill="transparent"
              className={`transition-colors ${
                m === month
                  ? "fill-surface-subtle"
                  : "hover:fill-surface-subtle"
              }`}
              onPointerMove={point(i)}
              onPointerDown={point(i)}
              onPointerLeave={(e) => {
                // A tap's tooltip stays until a tap elsewhere.
                if (e.pointerType !== "touch") setActive(null);
              }}
            />
          );
        })}
        {[max, half].map((v) => (
          <line
            key={v}
            pointerEvents="none"
            x1={0}
            x2={W}
            y1={yOf(v)}
            y2={yOf(v)}
            strokeWidth={1}
            strokeDasharray="2 3"
            className="stroke-border"
          />
        ))}
        <line
          pointerEvents="none"
          x1={0}
          x2={W}
          y1={BASE}
          y2={BASE}
          strokeWidth={1}
          className="stroke-border-strong"
        />
        {current.map((v, i) => {
          if (v === null) return null;
          const x = i * slot + (slot - barW) / 2;
          const m = monthOf(i);
          if (sign(v) === 0)
            return (
              <g key={m} data-bar={m} data-zero="true" pointerEvents="none">
                <rect
                  x={x}
                  y={BASE - 2}
                  width={barW}
                  height={2}
                  className="fill-chart-1"
                />
              </g>
            );
          const h = Math.max(heightOf(v), 2);
          const foot = Math.min(RADIUS, h);
          return (
            <g key={m} data-bar={m} data-zero="false" pointerEvents="none">
              {/* Rounded at the data end; the second rect squares the base. */}
              <rect
                x={x}
                y={BASE - h}
                width={barW}
                height={h}
                rx={Math.min(RADIUS, barW / 2)}
                className="fill-chart-1 motion-safe:transition-[height,y] motion-safe:duration-normal"
              />
              <rect
                x={x}
                y={BASE - foot}
                width={barW}
                height={foot}
                className="fill-chart-1"
              />
            </g>
          );
        })}
        {/* Last year's ticks, over the bars, so each shows whether its bar is higher. */}
        {before.map((v, i) => {
          if (v === null) return null;
          const m = monthOf(i);
          return (
            <rect
              key={m}
              data-tick={m}
              pointerEvents="none"
              x={i * slot + (slot - barW) / 2 - TICK_OVERHANG}
              y={Math.min(yOf(v) - 1, BASE - 2)}
              width={barW + 2 * TICK_OVERHANG}
              height={2}
              className="fill-text-muted motion-safe:transition-[y] motion-safe:duration-normal"
            />
          );
        })}
        {current.map((_, i) => {
          const m = monthOf(i);
          const chosen = m === month;
          const future = m > currentMonth;
          return (
            <text
              key={m}
              pointerEvents="none"
              x={i * slot + slot / 2}
              y={BASE + 18}
              textAnchor="middle"
              fontSize={12}
              fontWeight={chosen ? 500 : undefined}
              className={
                chosen
                  ? "fill-text"
                  : future
                    ? "fill-text-muted/60"
                    : "fill-text-muted"
              }
            >
              {initials
                ? narrow.format(new Date(Date.UTC(year, i, 1)))
                : monthName(m, vocab, "short")}
            </text>
          );
        })}
      </svg>
      {active && (
        <div
          data-testid="used-tip"
          className="pointer-events-none absolute z-20 w-max rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md"
          style={{
            top: Math.min(Math.max(active.y - 40, 0), BASE - 64),
            ...(active.x > W - TIP_ROOM
              ? { right: W - active.x + 12 }
              : { left: active.x + 12 }),
          }}
        >
          <div className="font-medium text-text">
            {monthName(monthOf(active.index), vocab)}
          </div>
          <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
            {[
              {
                y: year,
                v: current[active.index] ?? null,
                key: "bar" as const,
              },
              {
                y: year - 1,
                v: before[active.index] ?? null,
                key: "tick" as const,
              },
            ].map((row) => (
              <div key={row.key} className="contents">
                <dt className="flex items-center gap-1.5 text-text-muted">
                  <Swatch of={row.key} />
                  {row.y}
                </dt>
                <dd className="text-right font-medium text-text">
                  {quantity(row.v)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );

  return (
    <>
      {aligned ? (
        // The months-across table's grid: the axis in its label column, the plot over its
        // twelve months, the legend over Total and Average (with the same rule, unseen).
        <div aria-hidden="true" className={ACROSS_WRAPPER}>
          <table className={ACROSS_TABLE} style={ACROSS_TABLE_STYLE}>
            <AcrossColgroup />
            <tbody>
              <tr>
                <td className="p-0 align-top">{axis}</td>
                <td colSpan={12} className="p-0 align-top">
                  {area}
                </td>
                <td
                  colSpan={2}
                  className={`${ACROSS_TOTALS_RULE} border-transparent p-0 align-top`}
                >
                  <div className="mt-6 pl-3 pr-4 sm:pr-5">{legend}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div aria-hidden="true" className="flex gap-3">
          {axis}
          {area}
        </div>
      )}
      {/* A table ignores sr-only's 1px width: wrapped, it can't widen a phone's page. */}
      <div className="sr-only">
        <table>
          <caption>
            {hasBefore
              ? t("utilities.chart.caption", { year, previous: year - 1 })
              : t("utilities.chart.captionOne", { year })}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("utilities.table.month")}</th>
              <th scope="col">{year}</th>
              {hasBefore && <th scope="col">{year - 1}</th>}
            </tr>
          </thead>
          <tbody>
            {current.map((v, i) => (
              <tr key={i}>
                <th scope="row">{monthName(monthOf(i), vocab)}</th>
                <td>{quantity(v)}</td>
                {hasBefore && <td>{quantity(before[i] ?? null)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
