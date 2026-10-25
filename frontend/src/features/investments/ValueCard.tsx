import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ChartLine } from "lucide-react";
import { monthName } from "@/features/expenses/month";
import { axisMoney } from "@/features/expenses/overview/chartData";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { abs, add, marketPct, negate, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useElementSize } from "@/shared/useElementWidth";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Segmented } from "@/shared/ui/Segmented";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import {
  useValueHistory,
  type Overview,
  type ValueHistory,
  type ValueRange,
} from "./api";
import { MarketPct, pctDirection, toneOf } from "./ChangeFigure";
import { nothingPriced } from "./InvestmentsKpis";
import { useOwner } from "./owner";
import { dayLabel, formatPct, shortDay } from "./units";
import {
  chartGeometry,
  nearest,
  tableRows,
  xLabels,
  yDomain,
  type ValuePoint,
} from "./valueChart";

/**
 * The chart row's container (`InvestmentsPage`): named, because the Value card is a container
 * of its own (its readout's narrow form), and the plot's height follows the row's width.
 */
export const ROW_CONTAINER =
  "[container-name:valuerow] [container-type:inline-size]";
/** The plot keeps a fixed height: 192px stacked, 240px once the row is side by side. */
const PLOT_H = "h-48 [@container_valuerow_(min-width:54rem)]:h-60";

/** The mark tokens (not the AA text steps): the colour belongs to the range, not the point. */
const LINE = {
  up: "rgb(var(--success))",
  down: "rgb(var(--danger))",
  flat: "rgb(var(--chart-1))",
} as const;
const PUT_IN = "rgb(var(--text-muted))";
const CROSSHAIR = "rgb(var(--border-strong))";
const RING = "rgb(var(--surface))";
/** Round 2px dots, one every 5px. */
const DOTS = "0 5";
/** With this many points or fewer, every point gets its marker. */
const MARKED = 14;

const RANGES: ValueRange[] = ["last_30_days", "since_year", "all"];
const RANGE_KEY = "finpanel.valueRange";

/**
 * Last 30 days, Since January or All: one per-browser preference for every page and owner,
 * so it survives reloads. Storage that can't be read or written leaves the default.
 */
function useValueRange() {
  const [range, setRange] = useState<ValueRange>(() => {
    try {
      const saved = localStorage.getItem(RANGE_KEY);
      return RANGES.find((r) => r === saved) ?? "last_30_days";
    } catch {
      return "last_30_days";
    }
  });
  const choose = (next: ValueRange) => {
    setRange(next);
    try {
      localStorage.setItem(RANGE_KEY, next);
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  };
  return [range, choose] as const;
}

/** Each range's name: the KPI cells' own labels (Ruling 60), and All. */
function useRangeLabels(): Record<ValueRange, string> {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  return {
    last_30_days: t("investments.kpi.last30"),
    since_year: t("investments.kpi.sinceStart", {
      month: monthName("2000-01", displayLocale(i18n.language, locale)),
    }),
    all: t("investments.value.all"),
  };
}

/**
 * The owner's value over time (UX review value-card §2): a solid line of the value by day,
 * coloured by the range's market % (green up, red down, blue flat), and a dotted line of what
 * was there at the start plus what was put in since (Ruling 61, Ruling 63), so the gap between
 * them is what the market did. A fixed readout above the plot shows today at rest and the
 * point under the crosshair, the arrow keys or a finger otherwise; its figures at rest are the
 * KPI cell's. The table under it is the chart for screen readers.
 */
export function ValueCard({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const owner = useOwner();
  const labels = useRangeLabels();
  const [range, setRange] = useValueRange();
  const history = useValueHistory(owner?.id, range);
  const waiting = nothingPriced(overview);
  const data = history.data;
  if (!data && history.isPending && !waiting)
    return <ValueCardSkeleton className={className} />;
  const points = data?.points ?? [];
  const short = !!data && points.length < 2;

  let body: ReactNode;
  if (waiting)
    body = (
      <Still readout={["—", null]} message={t("investments.kpi.waiting")} />
    );
  else if (!data)
    body = (
      <Still readout={["—", null]}>
        <p className="text-sm text-text-muted">
          {errorMessage(history.error, t)}
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void history.refetch()}
        >
          {t("common.retry")}
        </Button>
      </Still>
    );
  else if (short)
    body = (
      <Still
        readout={[
          points[0] ? (
            <Money amount={points[0].value} currency={data.currency} />
          ) : (
            "—"
          ),
          points[0] ? t("investments.value.today") : null,
        ]}
      >
        <ChartLine aria-hidden="true" className="size-5 text-text-muted" />
        <p className="text-sm text-text-muted">
          {t("investments.kpi.readyTomorrow")}
        </p>
      </Still>
    );
  else
    body = (
      <Chart
        key={range}
        history={data}
        range={range}
        rangeLabel={labels[range]}
        busy={history.isPlaceholderData}
      />
    );

  return (
    <Card
      as="section"
      aria-labelledby={headingId}
      className={`flex h-full flex-col gap-3 [container-type:inline-size] ${className}`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("investments.value.title")}
        actions={
          !waiting &&
          !short && (
            <Segmented
              label={t("investments.value.range")}
              options={RANGES.map((r) => ({ value: r, label: labels[r] }))}
              value={range}
              onChange={setRange}
            />
          )
        }
      />
      {body}
    </Card>
  );
}

function Money({
  amount,
  currency,
  signed = false,
}: {
  amount: string;
  currency: string;
  signed?: boolean;
}) {
  const locale = useLocale();
  return (
    <Sensitive>
      {formatMoney(amount, currency, locale, {
        signDisplay: signed ? "exceptZero" : undefined,
      })}
    </Sensitive>
  );
}

/** A translated fragment around an amount ("€500.00 put in"), the amount blurred under Hide
 *  amounts while the words stay. */
function Fragment({
  text,
  amount,
}: {
  text: (amount: string) => string;
  amount: ReactNode;
}) {
  const [before, after] = text("\u0000").split("\u0000");
  return (
    <>
      {before}
      {amount}
      {after}
    </>
  );
}

/** The readout's two fixed lines, so the plot never moves: L1 the figures, L2 the context. */
function Readout({
  id,
  live,
  line1,
  line2,
  legend,
}: {
  id?: string;
  live?: boolean;
  line1: ReactNode;
  line2: ReactNode;
  legend?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-4">
      <div
        id={id}
        data-testid="value-readout"
        aria-live={live ? "polite" : undefined}
        className="min-w-0 flex-1"
      >
        <div className="flex h-6 items-baseline gap-x-2 overflow-hidden whitespace-nowrap">
          {line1}
        </div>
        <div className="h-4 truncate text-xs text-text-muted">{line2}</div>
      </div>
      {legend}
    </div>
  );
}

/** A state with no chart: the readout's lines, and a message where the plot would be. */
function Still({
  readout,
  message,
  children,
}: {
  readout: [ReactNode, ReactNode];
  message?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <Readout
        line1={
          <span className="text-base font-semibold tabular-nums text-text">
            {readout[0]}
          </span>
        }
        line2={readout[1]}
      />
      <div className="mt-auto pt-2">
        <div
          className={`flex flex-col items-center justify-center gap-2 text-center ${PLOT_H}`}
        >
          {message && <p className="text-sm text-text-muted">{message}</p>}
          {children}
        </div>
        <div className="mt-2 h-4" />
      </div>
    </>
  );
}

/** A tiny dotted rule, the put-in line's key. */
function DottedKey({ width = 16 }: { width?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={2}
      className="shrink-0 overflow-visible"
    >
      <line
        x1={1}
        y1={1}
        x2={width - 1}
        y2={1}
        stroke={PUT_IN}
        strokeWidth={2}
        strokeDasharray={DOTS}
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The figures for one point against the range's first: the API's own for today. */
function figuresAt(history: ValueHistory, i: number) {
  const { points, change } = history;
  const first = points[0]!;
  const p = points[i]!;
  if (i === points.length - 1 && change)
    return {
      value: p.value,
      change: change.change,
      pct: change.pct,
      putIn: change.added,
    };
  const moved = add(p.value, negate(first.value));
  return {
    value: p.value,
    change: moved,
    pct: marketPct(moved, first.value, p.put_in),
    putIn: p.put_in,
  };
}

/** A y label: whole units, or the decimals a small step needs. */
function useTickLabel(currency: string, step: number) {
  const locale = useLocale();
  return useMemo(() => {
    const decimals = Math.min(2, (String(step).split(".")[1] ?? "").length);
    if (decimals === 0) return axisMoney(locale, currency);
    const f = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    return (v: string) => f.format(v as never);
  }, [locale, currency, step]);
}

function Chart({
  history,
  range,
  rangeLabel,
  busy,
}: {
  history: ValueHistory;
  range: ValueRange;
  rangeLabel: string;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const readoutId = useId();
  const { points, currency } = history;
  const last = points.length - 1;
  const today = points[last]!.day;
  const [plotRef, size] = useElementSize<HTMLDivElement>();
  const plot = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const pressed = useRef(false);

  const measured = size && size.width > 0 && size.height > 0 ? size : null;
  const maxTicks = measured && measured.height >= 240 ? 5 : 3;
  const domain = useMemo(() => yDomain(points, maxTicks), [points, maxTicks]);
  const geometry = useMemo(
    () =>
      measured
        ? chartGeometry(points, measured.width, measured.height, maxTicks)
        : null,
    // `size` changes only when the plot really resizes (`useElementSize`).
    [points, measured, maxTicks],
  );
  const labels = useMemo(
    () =>
      measured
        ? xLabels(points, range, measured.width, vocab, {
            today: t("investments.value.today"),
          })
        : [],
    [points, range, measured, vocab, t],
  );
  const tickLabel = useTickLabel(currency, domain.step);

  // A refresh that drops the selected day returns to rest.
  const found =
    selected === null ? -1 : points.findIndex((p) => p.day === selected);
  const index = found < 0 ? last : found;
  const atRest = found < 0;
  const direction = pctDirection(history.change?.pct ?? null);
  const colour =
    direction > 0 ? LINE.up : direction < 0 ? LINE.down : LINE.flat;

  // A tap selects a point and keeps it after the finger lifts; a tap elsewhere clears it.
  useEffect(() => {
    if (selected === null) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!plot.current?.contains(e.target as Node)) setSelected(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [selected]);

  const pick = (clientX: number) => {
    if (!geometry || !plot.current) return;
    const x = clientX - plot.current.getBoundingClientRect().left;
    setSelected(points[nearest(geometry.xs, x)]!.day);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "mouse" || pressed.current) pick(e.clientX);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    pressed.current = true;
    pick(e.clientX);
  };
  const release = () => {
    pressed.current = false;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const to =
      e.key === "ArrowLeft"
        ? Math.max(0, index - 1)
        : e.key === "ArrowRight"
          ? Math.min(last, index + 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (to !== null) {
      e.preventDefault();
      setSelected(points[to]!.day);
    } else if (e.key === "Escape") {
      setSelected(null);
    }
  };

  const f = figuresAt(history, index);
  const putInSign = sign(f.putIn);
  const putIn =
    putInSign === 0 ? (
      t("investments.value.nothingPutIn")
    ) : (
      <Fragment
        text={(amount) =>
          t(
            putInSign > 0
              ? "investments.value.putIn"
              : "investments.value.takenOut",
            {
              amount,
            },
          )
        }
        amount={<Money amount={abs(f.putIn)} currency={currency} />}
      />
    );
  const startsLater = points[0]!.day > history.nominal_start;
  const dayOf = (i: number) =>
    i === last
      ? t("investments.value.today")
      : dayLabel(points[i]!.day, vocab, today);

  const line1 = (
    <>
      <span className="text-base font-semibold tabular-nums text-text">
        <Money amount={f.value} currency={currency} />
      </span>
      {/* A narrow card keeps the value and the %: the amount is on the axis. */}
      <span
        className={`hidden text-sm tabular-nums [@container(min-width:22rem)]:inline ${toneOf(sign(f.change))}`}
      >
        <Money amount={f.change} currency={currency} signed />
      </span>
      <MarketPct pct={f.pct} size="kpi" />
    </>
  );
  const line2 = (
    <>
      {dayOf(index)}
      {" · "}
      <span className="inline-flex items-center gap-1 align-middle">
        <DottedKey width={12} />
      </span>{" "}
      {putIn}
      {atRest && startsLater && (
        <>
          {" · "}
          {t("investments.change.from", {
            date: shortDay(points[0]!.day, vocab),
          })}
        </>
      )}
    </>
  );
  const legend = (
    <div
      aria-hidden="true"
      className="flex shrink-0 flex-col items-end gap-1 pt-1 text-xs text-text-muted"
    >
      <span className="flex items-center gap-1.5">
        <span
          className="h-0.5 w-4 rounded-full"
          style={{ background: colour }}
        />
        {t("investments.value.legendValue")}
      </span>
      <span className="flex items-center gap-1.5">
        <DottedKey />
        {t("investments.value.legendPutIn")}
      </span>
    </div>
  );

  const span = domain.hi - domain.lo;
  const top = (tick: number) => `${(1 - (tick - domain.lo) / span) * 100}%`;
  const hover = !atRest && geometry ? index : null;
  const markers = points.length <= MARKED ? points.map((_, i) => i) : [last];

  return (
    <>
      <Readout
        id={readoutId}
        live={focused}
        line1={line1}
        line2={line2}
        legend={legend}
      />
      <div className="mt-auto">
        <div className="flex gap-3 pt-2">
          <div
            aria-hidden="true"
            className={`relative w-14 shrink-0 text-right text-xs tabular-nums text-text-muted ${PLOT_H}`}
          >
            {domain.ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
                style={{ top: top(tick) }}
              >
                <Sensitive>{tickLabel(String(tick))}</Sensitive>
              </span>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div
              ref={(el) => {
                plot.current = el;
                plotRef(el);
              }}
              role="group"
              tabIndex={0}
              aria-label={t("investments.value.plotLabel", {
                range: rangeLabel,
              })}
              aria-describedby={readoutId}
              aria-busy={busy || undefined}
              className={`relative cursor-crosshair transition-opacity motion-reduce:transition-none ${PLOT_H} ${
                busy ? "opacity-60" : ""
              }`}
              style={{ touchAction: "pan-y" }}
              onPointerMove={onPointerMove}
              onPointerDown={onPointerDown}
              onPointerUp={release}
              onPointerCancel={release}
              onPointerLeave={(e) => {
                release();
                if (e.pointerType === "mouse") setSelected(null);
              }}
              onFocus={() => {
                setFocused(true);
                setSelected(today);
              }}
              onBlur={() => {
                setFocused(false);
                setSelected(null);
              }}
              onKeyDown={onKeyDown}
            >
              {/* One solid hairline per tick: the dotted line is the only dotted thing. */}
              {domain.ticks.map((tick) => (
                <div
                  key={tick}
                  aria-hidden="true"
                  className="absolute inset-x-0 border-t border-border"
                  style={{ top: top(tick) }}
                />
              ))}
              {geometry && measured && (
                <Lines
                  geometry={geometry}
                  width={measured.width}
                  height={measured.height}
                  colour={colour}
                  markers={markers}
                  hover={hover}
                />
              )}
            </div>
            <div
              aria-hidden="true"
              className="relative mt-2 h-4 text-xs text-text-muted"
            >
              {labels.map((l) => (
                <span
                  key={`${l.x}-${l.label}`}
                  className={`absolute top-0 whitespace-nowrap ${
                    l.align === "center" ? "-translate-x-1/2" : ""
                  }`}
                  style={
                    l.align === "end"
                      ? { right: (measured?.width ?? 0) - l.x }
                      : { left: l.x }
                  }
                >
                  {l.label}
                </span>
              ))}
            </div>
          </div>
        </div>
        <DataTable
          history={history}
          range={range}
          rangeLabel={rangeLabel}
          dayOf={dayOf}
        />
      </div>
    </>
  );
}

/** The drawing: wash, dotted line, value line, markers and the crosshair, in that order. */
function Lines({
  geometry,
  width,
  height,
  colour,
  markers,
  hover,
}: {
  geometry: NonNullable<ReturnType<typeof chartGeometry>>;
  width: number;
  height: number;
  colour: string;
  markers: number[];
  hover: number | null;
}) {
  const washId = useId();
  const dot = (x: number, y: number, fill: string, testId?: string) => (
    <circle
      data-testid={testId}
      cx={x}
      cy={y}
      r={4}
      fill={fill}
      stroke={RING}
      strokeWidth={2}
      style={{ paintOrder: "stroke" }}
    />
  );
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      <defs>
        <linearGradient id={washId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={colour} stopOpacity={0.12} />
          <stop offset="1" stopColor={colour} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={geometry.washPath} fill={`url(#${CSS.escape(washId)})`} />
      <path
        data-testid="value-put-in"
        d={geometry.putInPath}
        fill="none"
        stroke={PUT_IN}
        strokeWidth={2}
        strokeDasharray={DOTS}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        data-testid="value-line"
        d={geometry.valuePath}
        fill="none"
        stroke={colour}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {markers.map((i) => (
        <g key={i}>
          {dot(
            geometry.value[i]!.x,
            geometry.value[i]!.y,
            colour,
            "value-marker",
          )}
        </g>
      ))}
      {hover !== null && (
        <>
          <line
            data-testid="value-crosshair"
            x1={geometry.xs[hover]}
            x2={geometry.xs[hover]}
            y1={0}
            y2={height}
            stroke={CROSSHAIR}
            strokeWidth={1}
          />
          {dot(geometry.putIn[hover]!.x, geometry.putIn[hover]!.y, PUT_IN)}
          {dot(geometry.value[hover]!.x, geometry.value[hover]!.y, colour)}
        </>
      )}
    </svg>
  );
}

/** The chart as a table, for screen readers: the real accessible version of the drawing. */
function DataTable({
  history,
  range,
  rangeLabel,
  dayOf,
}: {
  history: ValueHistory;
  range: ValueRange;
  rangeLabel: string;
  dayOf: (i: number) => string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { points, currency } = history;
  const rows = tableRows(points, range);
  const word = (pct: string) => {
    const d = pctDirection(pct);
    return t(
      d > 0
        ? "investments.change.up"
        : d < 0
          ? "investments.change.down"
          : "investments.change.flat",
    );
  };
  return (
    <table className="sr-only">
      <caption>
        {t("investments.value.tableCaption", { range: rangeLabel })}
      </caption>
      <thead>
        <tr>
          <th scope="col">{t("investments.value.colDay")}</th>
          <th scope="col">{t("investments.value.colValue")}</th>
          <th scope="col">{t("investments.value.colPutIn")}</th>
          <th scope="col">{t("investments.value.colChange")}</th>
          <th scope="col">{t("investments.value.colMarket")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p: ValuePoint) => {
          const i = points.indexOf(p);
          const f = figuresAt(history, i);
          return (
            <tr key={p.day}>
              <th scope="row">{dayOf(i)}</th>
              <td>
                <Money amount={f.value} currency={currency} />
              </td>
              <td>
                <Money amount={f.putIn} currency={currency} signed />
              </td>
              <td>
                <Money amount={f.change} currency={currency} signed />
              </td>
              <td>
                {f.pct === null
                  ? "—"
                  : `${word(f.pct)} ${formatPct(abs(f.pct), locale, { decimals: 1 })}`}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The card's outline while its first figures load (§1.6). */
export function ValueCardSkeleton({ className = "" }: { className?: string }) {
  return (
    <Card
      aria-hidden="true"
      className={`flex h-full flex-col gap-3 ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-7 w-60" />
      </div>
      <div className="flex flex-col gap-1">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-36" />
      </div>
      <div className="mt-auto pt-2">
        <Skeleton className={`w-full rounded-md ${PLOT_H}`} />
        <div className="mt-2 h-4" />
      </div>
    </Card>
  );
}
