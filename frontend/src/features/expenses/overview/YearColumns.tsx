import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { ratio, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { currentMonth, monthLabel } from "../month";
import {
  OTHER,
  stackRects,
  UNCATEGORISED,
  type YearSeries,
  axisMoney,
} from "./chartData";
import { monthName } from "./labels";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useMediaQuery } from "@/shared/useMediaQuery";

const FALLBACK_W = 720; // used until the container has been measured (and in jsdom)
const TOP = 24;
const COLUMN = 24; // marks are capped at 24px; the rest of the slot is air
const GAP = 2; // surface-coloured gap between stacked segments
const RADIUS = 4;

/** A rect with only its top corners rounded: square at the baseline, round at the data end. */
function topRounded(x: number, y: number, w: number, h: number) {
  const r = Math.min(RADIUS, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Container width in CSS px, so one SVG unit is one pixel and text keeps its real size. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_W);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

type Props = {
  series: YearSeries;
  categories: Category[];
  currency: string;
  /** The drawing's accessible name. */
  title: string;
};

/**
 * Months as stacked columns, one segment per top category, with income as a line across
 * them on the same scale. Several series, so a legend names them; the colours follow the
 * kit's categorical order and everything else is Slate. The income line is drawn in the body
 * colour with a surface halo, not green: green is one of the category colours, and the line
 * must not read as one of them. Hovering a month gives its figures; a table elsewhere on the
 * page is the same data in full, and the accessible alternative to the drawing.
 *
 * Under "Hide amounts" the columns keep their shapes, the axis labels (HTML, beside the plot)
 * blur, and the native hover text, which cannot be blurred, says "hidden" in place of each
 * figure.
 */
/**
 * The legend row of both Dashboard trend views: on top, with room for its wrapped lines held
 * in reserve, so a longer legend never makes the card taller than the other view.
 */
export const LEGEND =
  "flex min-h-[3.25rem] items-start justify-end text-xs text-text-muted sm:min-h-10";

export function YearColumns({ series, categories, currency, title }: Props) {
  // Taller on a very wide screen, so the columns keep their proportions instead of
  // flattening as the chart widens. Laid out exactly as the Total view: TOP above the plot,
  // a 224px (or 288px) plot, 40px of month labels and "so far" below, so switching views
  // moves nothing.
  const tall = useMediaQuery("(min-width: 1800px)");
  const H = TOP + (tall ? 288 : 224) + 40;
  const BASE = H - 40;
  const PLOT = BASE - TOP;
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const titleId = useId();
  const hatchId = useId();
  const uncatId = useId();
  const [hidden] = useHideAmounts();
  const [ref, W] = useWidth();
  const { keys, months, max, half, colour, hasUncategorised } = series;
  const SLOT = W / Math.max(months.length, 1);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const nameOf = (key: string) =>
    key === OTHER ? t("expenses.overview.other") : (byId.get(key)?.name ?? key);
  const now = currentMonth();
  const hasImported = months.some((m) => m.source === "imported");
  const money = (a: string) => formatMoney(a, currency, locale);
  const axis = axisMoney(locale, currency);
  const tipMoney = (a: string) =>
    hidden ? t("common.amountHidden") : money(a);
  const yOf = (a: string) => BASE - ratio(a, max) * PLOT;
  const centre = (i: number) => i * SLOT + SLOT / 2;
  // The hover text for a month: what it spent and, when there was any, what came in. The
  // months can span two years, so each names its year.
  const tip = (m: (typeof months)[number]) =>
    [
      `${monthLabel(m.month, vocab)}: ${tipMoney(m.spent)}`,
      ...(sign(m.income) > 0
        ? [`${t("expenses.overview.income")}: ${tipMoney(m.income)}`]
        : []),
    ].join("\n");
  // The income line runs between months with data; an empty month leaves a gap, and the
  // segment into the running month is dashed because its income is still arriving.
  const incomeSegments = months.flatMap((m, i) => {
    const prev = months[i - 1];
    if (!prev || prev.source === "empty" || m.source === "empty") return [];
    return [{ from: i - 1, to: i, dashed: m.month === now }];
  });
  const grid = [
    { amount: max, y: TOP },
    { amount: half, y: yOf(half) },
  ];

  return (
    <div className="flex flex-col gap-4">
      <ul className={`${LEGEND} flex-wrap gap-x-4 gap-y-1.5`}>
        {keys.map((key) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`inline-block h-2.5 w-2.5 rounded-sm ${colour(key).swatch}`}
            />
            {nameOf(key)}
          </li>
        ))}
        {hasUncategorised && (
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(45deg, rgb(var(--chart-other)) 0 2px, transparent 2px 6px)",
              }}
            />
            {t("expenses.overview.toSortLegend")}
          </li>
        )}
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-0.5 w-3 bg-text" />
          {t("expenses.overview.income")}
        </li>
        {hasImported && (
          <li className="flex items-center gap-1.5">
            <svg aria-hidden="true" width="10" height="10">
              <rect
                width="10"
                height="10"
                rx="2"
                fill="rgb(var(--chart-other))"
              />
              <line
                x1="0"
                y1="10"
                x2="10"
                y2="0"
                stroke="rgb(var(--surface))"
                strokeWidth="2"
              />
            </svg>
            {t("expenses.overview.imported")}
          </li>
        )}
      </ul>
      {/* The y axis as in the Total view: three labels beside the plot, on its gridlines. */}
      <div className="flex gap-3">
        <div
          aria-hidden="true"
          className="relative mt-6 w-14 shrink-0 text-right text-xs tabular-nums text-text-muted"
          style={{ height: PLOT }}
        >
          <span className="absolute right-0 top-0 -translate-y-1/2">
            <Sensitive>{axis(max)}</Sensitive>
          </span>
          <span className="absolute right-0 top-1/2 -translate-y-1/2">
            <Sensitive>{axis(half)}</Sensitive>
          </span>
          <span className="absolute bottom-0 right-0 translate-y-1/2">
            {axis("0")}
          </span>
        </div>
        <div ref={ref} className="min-w-0 flex-1">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width={W}
            height={H}
            role="img"
            aria-labelledby={titleId}
            className="block max-w-full"
          >
            <title id={titleId}>{title}</title>
            <defs>
              <pattern
                id={hatchId}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  stroke="rgb(var(--surface))"
                  strokeWidth="2"
                  opacity="0.7"
                />
              </pattern>
              <pattern
                id={uncatId}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  stroke="rgb(var(--chart-other))"
                  strokeWidth="2"
                />
              </pattern>
            </defs>
            {/* Each month's whole slot answers the pointer, not just its painted marks, and tints
              on hover so it is clear which month the tooltip describes. Everything drawn on
              top lets the pointer through to it. */}
            {months.map((m, i) => (
              <rect
                key={m.month}
                x={i * SLOT + 1}
                y={TOP - 8}
                width={Math.max(SLOT - 2, 0)}
                height={BASE - TOP + 8}
                rx="4"
                fill="transparent"
                className="transition-colors hover:fill-surface-subtle"
              >
                <title>{tip(m)}</title>
              </rect>
            ))}
            {/* Recessive dashed gridlines at the scale maximum and half of it; their labels
              sit in the axis column beside the plot, as in the Total view. */}
            {grid.map((g) => (
              <line
                key={g.y}
                pointerEvents="none"
                x1="0"
                x2={W}
                y1={g.y}
                y2={g.y}
                stroke="rgb(var(--border))"
                strokeWidth="1"
                strokeDasharray="4 4"
              />
            ))}
            {months.map((m, i) => {
              const x = i * SLOT + (SLOT - COLUMN) / 2;
              const heights = [
                ...m.segments.map((s) =>
                  sign(s.amount) > 0 ? ratio(s.amount, max) * PLOT : 0,
                ),
                sign(m.uncategorised) > 0
                  ? ratio(m.uncategorised, max) * PLOT
                  : 0,
              ];
              const rects = stackRects(heights, BASE, GAP);
              const isNow = m.month === now;
              return (
                <g key={m.month} pointerEvents="none">
                  {rects.map((r) => {
                    const d = r.top
                      ? topRounded(x, r.y, COLUMN, r.h)
                      : `M${x},${r.y}h${COLUMN}v${r.h}h${-COLUMN}Z`;
                    const seg = m.segments[r.index];
                    const key = seg?.key ?? UNCATEGORISED;
                    return (
                      <g key={key}>
                        <path
                          d={d}
                          fill={seg ? colour(seg.key).css : `url(#${uncatId})`}
                        />
                        {!seg && (
                          <path
                            d={d}
                            fill="none"
                            stroke="rgb(var(--chart-other))"
                            strokeWidth="1"
                          />
                        )}
                        {seg && m.source === "imported" && (
                          <path d={d} fill={`url(#${hatchId})`} />
                        )}
                      </g>
                    );
                  })}
                  <text
                    x={centre(i)}
                    y={BASE + 18}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight={isNow ? 500 : undefined}
                    fill={isNow ? "rgb(var(--text))" : "rgb(var(--text-muted))"}
                  >
                    {monthName(m.month, vocab, "short")}
                  </text>
                  {isNow && (
                    <text
                      x={centre(i)}
                      y={BASE + 32}
                      textAnchor="middle"
                      fontSize="12"
                      fill="rgb(var(--text-muted))"
                    >
                      {t("expenses.overview.soFar")}
                    </text>
                  )}
                </g>
              );
            })}
            <line
              x1="0"
              x2={W}
              y1={BASE}
              y2={BASE}
              pointerEvents="none"
              stroke="rgb(var(--border-strong))"
              strokeWidth="1"
            />
            <g pointerEvents="none" data-testid="income-line">
              {[
                ["rgb(var(--surface))", 5],
                ["rgb(var(--text))", 2],
              ].map(([stroke, w]) => (
                <g key={String(w)}>
                  {incomeSegments.map((s) => (
                    <line
                      key={s.to}
                      x1={centre(s.from)}
                      y1={yOf(months[s.from]!.income)}
                      x2={centre(s.to)}
                      y2={yOf(months[s.to]!.income)}
                      stroke={String(stroke)}
                      strokeWidth={Number(w)}
                      strokeLinecap="round"
                      strokeDasharray={s.dashed && w === 2 ? "4 3" : undefined}
                    />
                  ))}
                </g>
              ))}
              {/* The running month's marker is hollow: its income is not all in yet. */}
              {months.map(
                (m, i) =>
                  m.source !== "empty" && (
                    <circle
                      key={m.month}
                      cx={centre(i)}
                      cy={yOf(m.income)}
                      r="3"
                      fill={
                        m.month === now
                          ? "rgb(var(--surface))"
                          : "rgb(var(--text))"
                      }
                      stroke={
                        m.month === now
                          ? "rgb(var(--text))"
                          : "rgb(var(--surface))"
                      }
                      strokeWidth={m.month === now ? 1.5 : 2}
                    />
                  ),
              )}
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
