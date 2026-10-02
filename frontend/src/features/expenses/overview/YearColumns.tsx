import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { ratio, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import type { Year } from "../api";
import { currentMonth } from "../month";
import { yearSeries } from "./chartData";
import { CARD, monthName, seriesColour, SWATCH } from "./labels";

const W = 720;
const H = 240;
const TOP = 24;
const BASE = 200;
const PLOT = BASE - TOP;
const SLOT = W / 12;
const COLUMN = 24; // marks are capped at 24px; the rest of the slot is air
const GAP = 2; // surface-coloured gap between stacked segments
const RADIUS = 4;

/** A rect with only its top corners rounded: square at the baseline, round at the data end. */
function topRounded(x: number, y: number, w: number, h: number) {
  const r = Math.min(RADIUS, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

type Props = { year: Year; categories: Category[] };

export function YearColumns({ year, categories }: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const titleId = useId();
  const hatchId = useId();
  const { keys, months, max } = yearSeries(year, categories);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const nameOf = (key: string) =>
    key === "other"
      ? t("expenses.overview.other")
      : (byId.get(key)?.name ?? key);
  const now = currentMonth();
  const hasImported = months.some((m) => m.source === "imported");
  const money = (a: string) => formatMoney(a, year.currency, locale);

  return (
    <section className={`${CARD} xl:col-span-2`}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={titleId}
        className="h-auto w-full"
      >
        <title id={titleId}>
          {t("expenses.overview.year", { year: year.year })}
        </title>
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
        </defs>
        {/* One recessive gridline at the scale maximum, labelled; the table carries the rest. */}
        <line
          x1="0"
          x2={W}
          y1={TOP}
          y2={TOP}
          stroke="rgb(var(--text-muted) / 0.25)"
          strokeWidth="1"
        />
        <text
          x="0"
          y={TOP - 6}
          fontSize="11"
          fill="rgb(var(--text-muted))"
          className="tabular-nums"
        >
          {money(max)}
        </text>
        {months.map((m, i) => {
          const x = i * SLOT + (SLOT - COLUMN) / 2;
          let cursor = BASE;
          const heights = m.segments.map((s) =>
            sign(s.amount) > 0 ? ratio(s.amount, max) * PLOT : 0,
          );
          const topIndex = heights.reduce((acc, h, k) => (h > 0 ? k : acc), -1);
          const label = `${monthName(m.month, vocab, "short")}${
            m.source === "imported" ? " ·" : ""
          }${m.month === now ? ` · ${t("expenses.overview.soFar")}` : ""}`;
          return (
            <g key={m.month}>
              <title>{`${monthName(m.month, vocab)}: ${money(m.spent)}`}</title>
              {m.segments.map((s, k) => {
                const h = heights[k] ?? 0;
                if (h <= 0) return null;
                cursor -= h;
                const top = k === topIndex;
                // The surface gap sits above every segment but the topmost.
                const y = cursor + (top ? 0 : GAP);
                const hh = top ? h : Math.max(h - GAP, 0.5);
                const d = top
                  ? topRounded(x, y, COLUMN, hh)
                  : `M${x},${y}h${COLUMN}v${hh}h${-COLUMN}Z`;
                return (
                  <g key={s.key}>
                    <path
                      d={d}
                      fill={seriesColour(s.key, keys.indexOf(s.key))}
                    />
                    {m.source === "imported" && (
                      <path d={d} fill={`url(#${hatchId})`} />
                    )}
                  </g>
                );
              })}
              {sign(m.income) > 0 && (
                <circle
                  cx={x + COLUMN / 2}
                  cy={BASE - clamp01(ratio(m.income, max)) * PLOT}
                  r="4"
                  fill="rgb(var(--text))"
                  stroke="rgb(var(--surface-muted))"
                  strokeWidth="2"
                />
              )}
              <text
                x={i * SLOT + SLOT / 2}
                y={BASE + 18}
                textAnchor="middle"
                fontSize="11"
                fill="rgb(var(--text-muted))"
              >
                {label}
              </text>
            </g>
          );
        })}
        <line
          x1="0"
          x2={W}
          y1={BASE}
          y2={BASE}
          stroke="rgb(var(--text-muted) / 0.5)"
          strokeWidth="1"
        />
      </svg>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
        {keys.map((key, i) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`inline-block h-2.5 w-2.5 rounded-sm ${
                key === "other" ? "bg-chart-other" : SWATCH[i]
              }`}
            />
            {nameOf(key)}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full bg-text"
          />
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
    </section>
  );
}
