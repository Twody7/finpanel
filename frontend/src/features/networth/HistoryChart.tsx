import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { axisMoney } from "@/features/expenses/overview/chartData";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { shortDay } from "@/features/investments/units";
import { errorMessage } from "@/shared/api/errorMessage";
import { add, negate, ratio, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { useElementWidth } from "@/shared/useElementWidth";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { Alert } from "@/shared/ui/Alert";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useNetWorthHistory, type HistoryPoint } from "./api";
import { DENSE, monthEnd, xLabels, yScale } from "./history";
import { fullDay } from "./items";

const FALLBACK_W = 720; // until the plot has been measured (and in jsdom)
const TOP = 24;
const LABELS = 40;
/** A slot narrower than this draws no dots: only the hovered one. */
const DOT_SLOT = 12;
/** Past this distance from the right edge, the tooltip sits left of the pointer. */
const TIP_ROOM = 200;
const CARD_CLASS = `${CARD} ${CARD_PADDING} flex flex-col gap-4`;
/** The plot's frame (24 + 240 + 40, or 24 + 168 + 40 from xl) while it loads. */
const PLOT_SKELETON = "h-[304px] xl:h-[232px]";

/**
 * The plot's height: fixed whatever the data. From xl the card sits beside the figures and
 * the row takes the taller of the two, so the plot is short enough for the card to match the
 * figures' own height (about 310px) rather than stretch them into empty space.
 */
function usePlotHeight() {
  return useMediaQuery("(min-width: 1280px)") ? 168 : 240;
}

/**
 * Colours are marks only: the tooltip and the table carry the values. Blue for Total, the lead
 * figure, over a light area; teal for Liquid, apart from it in lightness too. The Split card
 * keeps chart-2, 5 and 6, so on this page each colour means one thing.
 */
const SERIES = [
  // Liquid first, so Total, the page's lead figure, is drawn over it.
  {
    key: "liquid",
    label: "networth.history.liquid",
    stroke: "stroke-chart-4",
    fill: "fill-chart-4",
    swatch: "bg-chart-4",
    width: 2,
  },
  {
    key: "total",
    label: "networth.history.total",
    stroke: "stroke-chart-1",
    fill: "fill-chart-1",
    swatch: "bg-chart-1",
    width: 2.5,
  },
] as const;
const IN_TIP = [SERIES[1], SERIES[0]];

/**
 * The History card while its points load or when they fail: the same frame, at the plot's
 * height, so the row keeps its shape. With them, the chart.
 */
export function HistoryCard({
  currency,
  asOf,
  className = "",
}: {
  currency: string;
  asOf: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const history = useNetWorthHistory();
  const headingId = useId();
  if (history.data)
    return (
      <HistoryChart
        points={history.data}
        currency={currency}
        asOf={asOf}
        className={className}
      />
    );
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={history.isPending || undefined}
      className={`${CARD_CLASS} ${className}`}
    >
      <SectionHeader titleId={headingId} title={t("networth.history.title")} />
      {history.isError ? (
        <Alert tone="danger">{errorMessage(history.error, t)}</Alert>
      ) : (
        <Skeleton className={PLOT_SKELETON} />
      )}
    </section>
  );
}

/** The History card's outline while the page loads: its title and the plot's height. */
export function HistoryCardSkeleton({
  className = "",
}: {
  className?: string;
}) {
  return (
    <div aria-hidden="true" className={`${CARD_CLASS} ${className}`}>
      <Skeleton className="h-5 w-20" />
      <Skeleton className={PLOT_SKELETON} />
    </div>
  );
}

/**
 * Total and Liquid at each month end, then today, as two lines on one scale from 0. A closed
 * month end is a filled dot, an unclosed one and today hollow; the segment into today is
 * dashed, as it is still moving. Hovering or tapping a slot names its day, its state and both
 * figures. The drawing is hidden from assistive tech: a table carries the same figures.
 * With today alone there is nothing to draw: the card says when the first point comes.
 */
export function HistoryChart({
  points,
  currency,
  asOf,
  className = "",
}: {
  points: HistoryPoint[];
  currency: string;
  /** Today, for when the first month end comes while there is none. */
  asOf: string;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const plotH = usePlotHeight();
  const drawn = points.length >= 2;
  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD_CLASS} ${className}`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("networth.history.title")}
        actions={
          drawn && (
            <div
              aria-hidden="true"
              className="flex items-center gap-4 text-xs text-text-muted"
            >
              {/* Total first, as everywhere on the page. */}
              {IN_TIP.map((s) => (
                <span key={s.key} className="flex items-center gap-1.5">
                  <span className={`h-0.5 w-3 rounded-full ${s.swatch}`} />
                  {t(s.label)}
                </span>
              ))}
            </div>
          )
        }
      />
      {drawn ? (
        <Plot points={points} currency={currency} plotH={plotH} />
      ) : (
        <p
          className="grid place-items-center text-center text-sm text-text-muted"
          style={{ height: TOP + plotH + LABELS }}
        >
          {t("networth.history.first", {
            day: shortDay(monthEnd(points.at(-1)?.day ?? asOf), vocab),
          })}
        </p>
      )}
    </section>
  );
}

function Plot({
  points,
  currency,
  plotH,
}: {
  points: HistoryPoint[];
  currency: string;
  plotH: number;
}) {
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

  const W = measured && measured > 0 ? measured : FALLBACK_W;
  const BASE = TOP + plotH;
  const H = BASE + LABELS;
  const n = points.length;
  const last = n - 1;
  const slot = W / n;
  const cx = (i: number) => i * slot + slot / 2;
  const scale = yScale(points.flatMap((p) => [p.total, p.liquid]));
  const span = add(scale.max, negate(scale.min));
  const share = (v: string) => ratio(add(v, negate(scale.min)), span);
  const yOf = (v: string) => BASE - share(v) * plotH;
  const below = sign(scale.min) < 0;
  const dots = slot >= DOT_SLOT && n < DENSE;
  const axis = axisMoney(locale, currency, { compact: true });
  const money = (v: string) => formatMoney(v, currency, locale);
  const tipMoney = (v: string) =>
    hidden ? t("common.amountHidden") : money(v);
  const dayOf = (p: HistoryPoint, i: number) =>
    i === last
      ? t("networth.history.today")
      : `${fullDay(p.day, vocab)} · ${t(
          p.closed ? "networth.history.closed" : "networth.history.open",
        )}`;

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

  // The pointer snaps to the nearest slot; the tooltip follows the pointer itself.
  const point = (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const index = Math.min(Math.max(Math.floor(x / slot), 0), last);
    setActive({ index, x, y });
  };

  const path = (from: number, to: number, value: (p: HistoryPoint) => string) =>
    points
      .slice(from, to + 1)
      .map((p, i) => `${i === 0 ? "M" : "L"}${cx(from + i)},${yOf(value(p))}`)
      .join(" ");
  const anchorAt = (x: number, half: number) =>
    x - half < 0
      ? { x: 0, anchor: "start" as const }
      : x + half > W
        ? { x: W, anchor: "end" as const }
        : { x, anchor: "middle" as const };

  return (
    <>
      <div aria-hidden="true" className="flex gap-3">
        {/* The y axis: a label on each gridline, beside the plot. */}
        <div
          className="relative mt-6 w-14 shrink-0 text-right text-xs tabular-nums text-text-muted"
          style={{ height: plotH }}
        >
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
              style={{ top: (1 - share(tick)) * plotH }}
            >
              {sign(tick) === 0 ? (
                axis(tick)
              ) : (
                <Sensitive>{axis(tick)}</Sensitive>
              )}
            </span>
          ))}
        </div>
        <div ref={setBox} className="relative min-w-0 flex-1">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width={W}
            height={H}
            aria-hidden="true"
            className="block max-w-full overflow-visible"
          >
            {scale.ticks.map((tick) => (
              <line
                key={tick}
                x1={0}
                x2={W}
                y1={yOf(tick)}
                y2={yOf(tick)}
                strokeWidth={1}
                // Below zero, the zero line stands out from the other gridlines.
                className={
                  below && sign(tick) === 0
                    ? "stroke-border-strong"
                    : "stroke-border"
                }
              />
            ))}
            {/* Under Total, closed to the zero line: below zero it fills up to it. Before the
                hover line, so the fill never tints it. */}
            <path
              data-testid="history-area"
              d={`${path(0, last, (p) => p.total)} L${cx(last)},${yOf("0")} L${cx(0)},${yOf("0")} Z`}
              className="fill-chart-1/10 dark:fill-chart-1/15"
            />
            {active && (
              <line
                data-testid="history-cursor"
                x1={cx(active.index)}
                x2={cx(active.index)}
                y1={TOP}
                y2={BASE}
                strokeWidth={1}
                className="stroke-border-strong"
              />
            )}
            {SERIES.map((s) => {
              const value = (p: HistoryPoint) => p[s.key];
              return (
                <g key={s.key} data-series={s.key} className={s.stroke}>
                  {last >= 2 && (
                    <path
                      d={path(0, last - 1, value)}
                      fill="none"
                      strokeWidth={s.width}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {/* Into today: still moving, so dashed. */}
                  <path
                    d={path(last - 1, last, value)}
                    fill="none"
                    strokeWidth={s.width}
                    strokeLinecap="round"
                    strokeDasharray="4 3"
                  />
                  {points.map((p, i) => {
                    const on = active?.index === i;
                    if (!dots && !on) return null;
                    const filled = p.closed && i !== last;
                    return (
                      <circle
                        key={p.day}
                        data-closed={String(filled)}
                        cx={cx(i)}
                        cy={yOf(value(p))}
                        r={on ? 4 : 3}
                        strokeWidth={filled ? 0 : 1.5}
                        className={filled ? s.fill : "fill-surface"}
                      />
                    );
                  })}
                </g>
              );
            })}
            {xLabels(
              points.map((p) => p.day),
              slot,
            ).map((l) => {
              const day = points[l.index]!.day;
              const at = anchorAt(cx(l.index), l.today ? 20 : 14);
              return (
                <g key={l.index}>
                  <text
                    x={at.x}
                    y={BASE + 18}
                    textAnchor={at.anchor}
                    fontSize={12}
                    fontWeight={l.today ? 500 : undefined}
                    className={l.today ? "fill-text" : "fill-text-muted"}
                  >
                    {l.today
                      ? t("networth.history.today")
                      : monthName(day.slice(0, 7), vocab, "short")}
                  </text>
                  {l.year && (
                    <text
                      x={at.x}
                      y={BASE + 32}
                      textAnchor={at.anchor}
                      fontSize={12}
                      className="fill-text-muted"
                    >
                      {day.slice(0, 4)}
                    </text>
                  )}
                </g>
              );
            })}
            {/* The whole plot answers the pointer, last so nothing drawn covers it. */}
            <rect
              data-testid="history-plot"
              x={0}
              y={0}
              width={W}
              height={BASE}
              fill="transparent"
              onPointerMove={point}
              onPointerDown={point}
              onPointerLeave={(e) => {
                // A tap's tooltip stays until a tap elsewhere.
                if (e.pointerType !== "touch") setActive(null);
              }}
            />
          </svg>
          {active && (
            <div
              data-testid="history-tip"
              className="pointer-events-none absolute z-20 w-max rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md"
              style={{
                top: Math.min(Math.max(active.y - 40, 0), BASE - 72),
                ...(active.x > W - TIP_ROOM
                  ? { right: W - active.x + 12 }
                  : { left: active.x + 12 }),
              }}
            >
              <div className="font-medium text-text">
                {dayOf(points[active.index]!, active.index)}
              </div>
              <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
                {IN_TIP.map((s) => (
                  <div key={s.key} className="contents">
                    <dt className="flex items-center gap-1.5 text-text-muted">
                      <span className={`h-0.5 w-3 rounded-full ${s.swatch}`} />
                      {t(s.label)}
                    </dt>
                    <dd className="text-right text-text">
                      {tipMoney(points[active.index]![s.key])}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      </div>
      {/* A table ignores sr-only's 1px width: wrapped, it can't widen a phone's page. */}
      <div className="sr-only">
        <table>
          <caption>{t("networth.history.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("networth.history.colMonth")}</th>
              <th scope="col">{t("networth.history.total")}</th>
              <th scope="col">{t("networth.history.liquid")}</th>
              <th scope="col">{t("networth.history.colState")}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={p.day}>
                <th scope="row">{fullDay(p.day, vocab)}</th>
                <td>
                  <Sensitive>{money(p.total)}</Sensitive>
                </td>
                <td>
                  <Sensitive>{money(p.liquid)}</Sensitive>
                </td>
                <td>
                  {t(
                    i === last
                      ? "networth.history.today"
                      : p.closed
                        ? "networth.history.closed"
                        : "networth.history.open",
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
