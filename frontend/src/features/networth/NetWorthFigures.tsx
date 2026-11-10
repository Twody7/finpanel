import { Fragment, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { Arrow } from "@/features/investments/ChangeFigure";
import { formatPct, shortDay } from "@/features/investments/units";
import { abs, compare, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { NetWorth, NetWorthChange } from "./api";
import { monthEnd } from "./history";
import { useFlash } from "./items";

const BAND = `${CARD} overflow-hidden`;
/**
 * Total and Liquid stacked on a phone, side by side from sm; with `stacked`, stacked again from
 * xl, where the band is the narrow column beside History and its two cells share that card's
 * height. gap-px over a border-coloured ground draws the divider at every width.
 */
const GRID = "grid grid-cols-1 gap-px bg-border sm:grid-cols-2";
const GRID_STACKED = `${GRID} xl:h-full xl:grid-cols-1 xl:grid-rows-2`;
const CELL = "bg-surface p-4 sm:p-5 [container-type:inline-size]";
/** Stacked beside History (from xl), a cell may be taller than its figure: centred in it. */
const CELL_STACKED = `${CELL} xl:flex xl:flex-col xl:justify-center`;
/**
 * Each cell decides by its own width: from 28rem the change lines sit right of the figure,
 * narrower under it. Packed at the top of its block (the stacked cell centres the block).
 */
const FIGURE =
  "grid content-start gap-1 [@container(min-width:28rem)]:grid-cols-[auto_1fr] [@container(min-width:28rem)]:gap-x-6";
/** Past this many, the left-out tip counts the rest. */
const LEFT_OUT_SHOWN = 5;

/** A rise is green; a fall keeps the body colour (its minus sign says it); none is muted. */
const changeTone = (amount: string) => {
  const s = sign(amount);
  return s > 0 ? "text-success" : s < 0 ? "text-text" : "text-text-muted";
};

/**
 * The page's headline figures as one card of two cells, Total and Liquid, each with its
 * change since the last month end and since 31 December. What was left out for want of an
 * exchange rate is named behind an ⓘ after the Total's label (it covers both figures).
 */
export function NetWorthFigures({
  netWorth,
  liquidItems,
  stacked = false,
  className = "",
}: {
  netWorth: NetWorth;
  /** Some thing owned counts as liquid: Liquid's note says so. */
  liquidItems: boolean;
  /** The narrow column beside History (from xl): Total above Liquid. */
  stacked?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const empty = !netWorth.has_data;
  return (
    <section aria-labelledby={headingId} className={`${BAND} ${className}`}>
      <h2 id={headingId} className="sr-only">
        {t("networth.kpi.title")}
      </h2>
      <dl className={stacked ? GRID_STACKED : GRID}>
        <Figure
          label={t("networth.kpi.total")}
          tip={<LeftOutTip netWorth={netWorth} />}
          amount={netWorth.total}
          netWorth={netWorth}
          pick="total"
          stacked={stacked}
          note={empty ? t("networth.kpi.nothing") : t("networth.kpi.totalNote")}
        />
        <Figure
          label={t("networth.kpi.liquid")}
          amount={netWorth.liquid}
          netWorth={netWorth}
          pick="liquid"
          stacked={stacked}
          note={
            empty
              ? t("networth.kpi.nothing")
              : liquidItems
                ? t("networth.kpi.liquidNoteItems")
                : t("networth.kpi.liquidNote")
          }
        />
      </dl>
    </section>
  );
}

function Figure({
  label,
  tip,
  amount,
  netWorth,
  pick,
  stacked,
  note,
}: {
  label: string;
  tip?: ReactNode;
  amount: string;
  netWorth: NetWorth;
  pick: "total" | "liquid";
  stacked: boolean;
  note: string;
}) {
  const locale = useLocale();
  const empty = !netWorth.has_data;
  const flash = useFlash(amount);
  return (
    <div className={stacked ? CELL_STACKED : CELL}>
      <div className={FIGURE}>
        <dt className="col-span-full flex items-center gap-1 text-sm text-text-muted">
          {label}
          {tip}
        </dt>
        <dd className="whitespace-nowrap text-3xl font-semibold tabular-nums tracking-tight text-text">
          {empty ? (
            "—"
          ) : (
            // A figure below zero is red, as Home shows a negative balance; its minus sign
            // says it too.
            <span
              // Remounted on each new figure (a thing saved), so the highlight runs once.
              key={flash.key}
              className={`rounded-sm ${flash.className} ${sign(amount) < 0 ? "text-danger" : ""}`}
            >
              <Sensitive>
                {formatMoney(amount, netWorth.currency, locale)}
              </Sensitive>
            </span>
          )}
        </dd>
        {!empty && (
          <dd className="flex flex-col gap-0.5 text-sm [@container(min-width:28rem)]:self-center">
            <ChangeLines netWorth={netWorth} pick={pick} />
          </dd>
        )}
        <dd className="col-span-full text-xs text-text-muted">{note}</dd>
      </div>
    </div>
  );
}

/**
 * "+€2,100.00 since 31 Oct", then "−€1,050.00 since 31 Dec": one line in January, when both
 * compare with 31 December. A change with no point to compare with has no line; with
 * neither, one muted line says when they start (this month's end).
 */
function ChangeLines({
  netWorth,
  pick,
}: {
  netWorth: NetWorth;
  pick: "total" | "liquid";
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const month = netWorth.since_month_end;
  const year = netWorth.since_year_end;
  const changes = [
    month,
    year && year.base_day !== month?.base_day ? year : null,
  ].filter((c): c is NetWorthChange => c !== null);
  if (changes.length === 0)
    return (
      <span className="text-text-muted">
        {t("networth.change.from", {
          day: shortDay(monthEnd(netWorth.as_of), vocab),
        })}
      </span>
    );
  return (
    <>
      {changes.map((c) => (
        <ChangeLine
          key={c.base_day}
          change={c}
          pick={pick}
          currency={netWorth.currency}
        />
      ))}
    </>
  );
}

/**
 * One change, "+€2,100.00 ▲ 0.5% since 31 Oct": the page's lines and Home's one alike. The
 * amount and its % stay together; the line may wrap before "since …" on a narrow cell.
 */
export function ChangeLine({
  change,
  pick,
  currency,
}: {
  change: NetWorthChange;
  pick: "total" | "liquid";
  currency: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const amount = change[pick];
  // The copy places the amount; it is toned and blurred on its own, the rest stays muted.
  const SLOT = "\u0000";
  const [before, after] = t("networth.change.since", {
    amount: SLOT,
    day: shortDay(change.base_day, vocab),
  }).split(SLOT);
  return (
    <span className="text-text-muted">
      <span className="whitespace-nowrap">
        {before}
        <span className={`font-medium tabular-nums ${changeTone(amount)}`}>
          <Sensitive>
            {formatMoney(amount, currency, locale, {
              signDisplay: "exceptZero",
            })}
          </Sensitive>
        </span>
        <ChangePct pct={change[`${pick}_pct`]} />
      </span>{" "}
      <span className="whitespace-nowrap">{after?.trimStart()}</span>
    </span>
  );
}

/**
 * The change as a smaller "▲ 0.5%" in the colour of its own sign (the kit's tones, not
 * Investments' red); the arrow carries the direction, a hidden word says it to a screen
 * reader. Not blurred under Hide amounts: it gives no amount away. Nothing without a
 * percentage (its base was zero or negative).
 */
function ChangePct({ pct }: { pct: string | null }) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (pct === null) return null;
  // What is shown decides the direction: 0.04% shows as 0.0%, unchanged, not a green ▲.
  const direction = compare(abs(pct), "0.05") < 0 ? 0 : sign(pct);
  return (
    <span
      className={`ml-1.5 text-xs font-medium tabular-nums ${
        direction > 0
          ? "text-success"
          : direction < 0
            ? "text-text"
            : "text-text-muted"
      }`}
    >
      {" "}
      <span className="sr-only">
        {t(
          direction > 0
            ? "networth.change.up"
            : direction < 0
              ? "networth.change.down"
              : "networth.change.flat",
        )}
      </span>{" "}
      {direction !== 0 && <Arrow up={direction > 0} />}
      {formatPct(abs(pct), locale, { decimals: 1 })}
    </span>
  );
}

/**
 * The warning ⓘ naming what has no exchange rate, one per line, five at most and then how
 * many more; nothing when everything converted.
 */
export function LeftOutTip({ netWorth }: { netWorth: NetWorth }) {
  const { t } = useTranslation();
  const out = netWorth.left_out;
  if (out.length === 0) return null;
  const lines = [
    t("networth.leftOut.head"),
    ...out
      .slice(0, LEFT_OUT_SHOWN)
      .map((l) =>
        t("networth.leftOut.line", { name: l.name, currency: l.currency }),
      ),
    ...(out.length > LEFT_OUT_SHOWN
      ? [t("networth.leftOut.more", { count: out.length - LEFT_OUT_SHOWN })]
      : []),
    t("networth.leftOut.tail"),
  ];
  return (
    <InfoTip
      tone="warning"
      label={t("networth.leftOut.label", { count: out.length })}
      tip={lines.map((line, i) => (
        // A space between the lines, so a screen reader doesn't run them together.
        <Fragment key={i}>
          {i > 0 && " "}
          <span className="block">{line}</span>
        </Fragment>
      ))}
    />
  );
}

/** The band's outline while the figures load: the same cells, so nothing reflows. */
export function NetWorthFiguresSkeleton({
  stacked = false,
  className = "",
}: {
  stacked?: boolean;
  className?: string;
}) {
  return (
    <div aria-hidden="true" className={`${BAND} ${className}`}>
      <div className={stacked ? GRID_STACKED : GRID}>
        {[0, 1].map((i) => (
          <div key={i} className={`${CELL} flex flex-col gap-2`}>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>
    </div>
  );
}
