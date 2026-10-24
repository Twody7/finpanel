import { useId, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { addMonths, currentMonth, monthName } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { abs, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Stat } from "@/shared/ui/Stat";
import type { Change, Overview } from "./api";
import { compareUnits } from "./entryForm";
import { formatPct, isMonthEnd, shortDay } from "./units";

const CELL = "bg-surface p-4 sm:p-5";

/**
 * Each cell's grid classes, by how many cells show: four (two changes), or three when both
 * changes start on the same day. Literal strings, so Tailwind finds every class. The band
 * decides by its own width: two columns below 48rem (Worth across both, the changes sharing
 * a row), one row from 48rem.
 */
const LAYOUT = {
  4: {
    grid: "[@container(min-width:48rem)]:grid-cols-[1.4fr_repeat(3,minmax(0,1fr))]",
    worth: "col-span-2 [@container(min-width:48rem)]:col-span-1",
    paid: "col-span-2 [@container(min-width:48rem)]:col-span-1",
  },
  3: {
    grid: "[@container(min-width:48rem)]:grid-cols-[1.4fr_repeat(2,minmax(0,1fr))]",
    worth: "col-span-2 [@container(min-width:48rem)]:col-span-1",
    paid: "",
  },
} as const;

const BAND = `${CARD} overflow-hidden [container-type:inline-size]`;

/** A gain is green; a fall keeps the body colour and its minus sign (a dip is not an error). */
const tone = (amount: string) => (sign(amount) > 0 ? "text-success" : "");

/**
 * The investments' headline figures as one card divided into cells (Home's band shape):
 * Worth today, the change since last month's close and since January (one cell when both
 * start on the same day), and Paid vs worth.
 */
export function InvestmentsKpis({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const money = (v: string, signed = false) =>
    formatMoney(v, overview.currency, locale, {
      signDisplay: signed ? "exceptZero" : undefined,
    });
  const { last_30_days: month, since_year: year } = overview;
  const merged = !!month && !!year && month.base_day === year.base_day;
  const layout = LAYOUT[merged ? 3 : 4];
  const counted = overview.accounts.filter((a) => sign(a.value) > 0).length;
  const waiting = nothingPriced(overview);

  const label = (change: Change | null, kind: "month" | "year") => {
    if (change && !isMonthEnd(change.base_day))
      return t("investments.kpi.sinceDay", {
        date: shortDay(change.base_day, vocab),
      });
    if (kind === "year" && (!change || change.base_day.endsWith("-12-31")))
      return t("investments.kpi.sinceStart", {
        month: monthName("2000-01", vocab),
      });
    // Before the first valuation: the close it will be compared with.
    const base = change?.base_day.slice(0, 7) ?? addMonths(currentMonth(), -1);
    return t("investments.kpi.sinceClose", { month: monthName(base, vocab) });
  };

  const changeCell = (change: Change | null, kind: "month" | "year") => {
    // The market's part of the change: with money added or taken out, the percentage says
    // so, as it is not the whole amount beside it.
    const pctText =
      change?.pct != null
        ? formatPct(change.pct, locale, { decimals: 1, signed: true })
        : null;
    const pct =
      pctText && change && sign(change.added) !== 0
        ? t("investments.kpi.marketPct", { pct: pctText })
        : pctText;
    const moved =
      change && sign(change.added) !== 0 ? (
        <Trans
          i18nKey={
            sign(change.added) > 0
              ? "investments.kpi.added"
              : "investments.kpi.takenOut"
          }
          values={{ amount: money(abs(change.added)) }}
          components={{ amount: <Sensitive>{null}</Sensitive> }}
        />
      ) : null;
    return (
      <div key={kind} className={CELL}>
        <Stat
          fit
          label={label(change, kind)}
          value={
            change && !waiting ? (
              <span className={tone(change.change)}>
                <Sensitive>{money(change.change, true)}</Sensitive>
              </span>
            ) : (
              "—"
            )
          }
          note={
            waiting
              ? t("investments.kpi.waitingPrice")
              : change
                ? join([pct, moved])
                : t("investments.kpi.readyTonight")
          }
        />
      </div>
    );
  };

  // Paid vs worth left the API (owner feedback round 1); the frontend task removes its cell.
  const paid = null as { amount: string; partial: boolean } | null;
  return (
    <section aria-labelledby={headingId} className={`${BAND} ${className}`}>
      <h2 id={headingId} className="sr-only">
        {t("investments.kpi.title")}
      </h2>
      {/* gap-px over a border-coloured ground draws the dividers at every width. */}
      <dl className={`grid grid-cols-2 gap-px bg-border ${layout.grid}`}>
        <div className={`${CELL} ${layout.worth}`}>
          <Stat
            emphasis
            fit
            label={t("investments.kpi.worth")}
            value={<Sensitive>{money(overview.worth)}</Sensitive>}
            // No "Across 0 accounts": with nothing priced the note below says why.
            note={
              counted > 0
                ? t("investments.kpi.accounts", { count: counted })
                : undefined
            }
            extra={leftOutNotes(overview, t).map((text) => (
              <dd
                key={text}
                className="flex items-center gap-1.5 text-xs text-text-muted"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-warning"
                />
                {text}
              </dd>
            ))}
          />
        </div>
        {changeCell(month, "month")}
        {!merged && changeCell(year, "year")}
        <div className={`${CELL} ${layout.paid}`}>
          <Stat
            fit
            label={t("investments.kpi.paidVsWorth")}
            value={
              paid ? (
                <span className={tone(paid.amount)}>
                  <Sensitive>{money(paid.amount, true)}</Sensitive>
                </span>
              ) : (
                "—"
              )
            }
            note={
              !paid
                ? t("investments.kpi.paidNone")
                : paid.partial
                  ? t("investments.kpi.paidPartial")
                  : t("investments.kpi.paidNote")
            }
          />
        </div>
      </dl>
    </section>
  );
}

/** The band's outline while the overview loads: the same cells, so nothing reflows. */
export function InvestmentsKpisSkeleton() {
  return (
    <div aria-hidden="true" className={BAND}>
      <div className={`grid grid-cols-2 gap-px bg-border ${LAYOUT[4].grid}`}>
        {[LAYOUT[4].worth, "", "", LAYOUT[4].paid].map((span, i) => (
          <div key={i} className={`${CELL} ${span} flex flex-col gap-2`}>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-3 w-28" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Whether the lines held have no price at all yet (a first holding on a market no source has
 * priced): every figure is then €0.00 for want of a price, not because nothing moved.
 */
export const nothingPriced = (overview: Overview) =>
  overview.unpriced > 0 &&
  !overview.groups.some((g) =>
    g.lines.some((l) => l.value !== null && compareUnits(l.units, "0") !== 0),
  );

/**
 * Why lines are left out of the worth, said apart: no price yet, or a price in a currency
 * with no exchange rate (one the ECB doesn't quote), which "no price yet" would misname.
 */
export function leftOutNotes(
  overview: Overview,
  t: (key: string, options?: Record<string, unknown>) => string,
): string[] {
  const noRate = overview.groups
    .flatMap((g) => g.lines)
    .filter((l) => !l.sold_out && l.value === null && l.price !== null);
  const currencies = [...new Set(noRate.map((l) => l.price!.currency))].sort();
  const noPrice = overview.unpriced - noRate.length;
  return [
    noPrice > 0 ? t("investments.kpi.unpriced", { count: noPrice }) : null,
    noRate.length > 0
      ? t("investments.kpi.noRate", {
          count: noRate.length,
          currencies: currencies.join(", "),
        })
      : null,
  ].filter((x): x is string => x !== null);
}

/** "+3.0% · €200.00 added": the parts that are there, joined. */
function join(parts: ReactNode[]) {
  const shown = parts.filter(Boolean);
  if (shown.length === 0) return undefined;
  return shown.map((p, i) => (
    <span key={i}>
      {i > 0 && " · "}
      {p}
    </span>
  ));
}
