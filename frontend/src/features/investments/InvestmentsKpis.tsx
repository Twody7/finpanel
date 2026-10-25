import { useOwner } from "./owner";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { monthName } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Stat } from "@/shared/ui/Stat";
import type { Change, Overview } from "./api";
import { ChangeFigure } from "./ChangeFigure";
import { compareUnits } from "./entryForm";
import { isLast30, shortDay, symbolList } from "./units";

const CELL = "bg-surface p-4 sm:p-5";

/**
 * Each cell's grid classes, by how many cells show: three (Worth and two changes), or two
 * when both changes start on the same day. Literal strings, so Tailwind finds every class.
 * The band decides by its own width: two columns below 48rem (Worth across both, the changes
 * sharing a row), one row from 48rem.
 */
const LAYOUT = {
  3: {
    grid: "[@container(min-width:48rem)]:grid-cols-[1.4fr_repeat(2,minmax(0,1fr))]",
    change: "",
  },
  2: {
    grid: "[@container(min-width:48rem)]:grid-cols-[1.4fr_1fr]",
    change: "col-span-2 [@container(min-width:48rem)]:col-span-1",
  },
} as const;
const WORTH = "col-span-2 [@container(min-width:48rem)]:col-span-1";

const BAND = `${CARD} overflow-hidden [container-type:inline-size]`;

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * The investments' headline figures as one card divided into cells (Home's band shape):
 * Worth today, then the change over the last 30 days and since January (one cell when both
 * start on the same day). Short labels; what isn't counted, and what was added, sit behind
 * an ⓘ and the %'s tooltip (UX review feedback-1 §1.3).
 */
export function InvestmentsKpis({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const owner = useOwner();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const now = new Date();
  const { last_30_days: recent, since_year: year } = overview;
  const merged = !!recent && !!year && recent.base_day === year.base_day;
  const layout = LAYOUT[merged ? 2 : 3];
  const counted = overview.accounts.filter((a) => sign(a.value) > 0).length;
  const waiting = nothingPriced(overview);
  const sinceDay = (change: Change) =>
    t("investments.kpi.sinceDay", { date: shortDay(change.base_day, vocab) });

  const labels = {
    recent: (c: Change | null) =>
      !c || isLast30(c.base_day, now)
        ? t("investments.kpi.last30")
        : sinceDay(c),
    year: (c: Change | null) =>
      !c || c.base_day.endsWith("-12-31")
        ? t("investments.kpi.sinceStart", {
            month: monthName("2000-01", vocab),
          })
        : sinceDay(c),
  };

  const changeCell = (change: Change | null, kind: "recent" | "year") => (
    <div key={kind} className={`${CELL} ${layout.change}`}>
      <Stat
        fit
        label={labels[kind](change)}
        value={
          change && !waiting ? (
            <ChangeFigure
              change={change}
              currency={overview.currency}
              size="kpi"
            />
          ) : (
            "—"
          )
        }
        // Nothing priced: the Worth cell's ⓘ already says why.
        note={
          !change && !waiting ? t("investments.kpi.readyTomorrow") : undefined
        }
      />
    </div>
  );

  const leftOut = overview.unpriced > 0 && (
    <InfoTip
      tone="warning"
      label={t("investments.kpi.leftOut.label", { count: overview.unpriced })}
      tip={<Lines lines={leftOutLines(overview, t)} />}
    />
  );
  const worthNote = waiting ? (
    <Noted text={t("investments.kpi.waiting")} tip={leftOut} />
  ) : counted > 0 || leftOut ? (
    <Noted
      text={
        counted > 0 ? t("investments.kpi.accounts", { count: counted }) : null
      }
      tip={leftOut}
    />
  ) : undefined;

  return (
    <section aria-labelledby={headingId} className={`${BAND} ${className}`}>
      <h2 id={headingId} className="sr-only">
        {owner
          ? t("investments.kpi.titleChild", { name: owner.name })
          : t("investments.kpi.title")}
      </h2>
      {/* gap-px over a border-coloured ground draws the dividers at every width. */}
      <dl className={`grid grid-cols-2 gap-px bg-border ${layout.grid}`}>
        <div className={`${CELL} ${WORTH}`}>
          <Stat
            emphasis
            fit
            label={t("investments.kpi.worth")}
            value={
              waiting ? (
                "—"
              ) : (
                <Sensitive>
                  {formatMoney(overview.worth, overview.currency, locale)}
                </Sensitive>
              )
            }
            note={worthNote}
          />
        </div>
        {merged ? (
          <div className={`${CELL} ${layout.change}`}>
            <Stat
              fit
              label={labels.recent(recent)}
              value={
                waiting ? (
                  "—"
                ) : (
                  <ChangeFigure
                    change={recent!}
                    currency={overview.currency}
                    size="kpi"
                  />
                )
              }
            />
          </div>
        ) : (
          <>
            {changeCell(recent, "recent")}
            {changeCell(year, "year")}
          </>
        )}
      </dl>
    </section>
  );
}

/** A note with its ⓘ right after the words. */
function Noted({ text, tip }: { text: string | null; tip: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      {text}
      {tip}
    </span>
  );
}

/** A tip of one or more lines. */
function Lines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </>
  );
}

/** The band's outline while the overview loads: the same cells, so nothing reflows. */
export function InvestmentsKpisSkeleton() {
  return (
    <div aria-hidden="true" className={BAND}>
      <div className={`grid grid-cols-2 gap-px bg-border ${LAYOUT[3].grid}`}>
        {[WORTH, "", ""].map((span, i) => (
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
 * Why lines are left out of the worth, one line per reason, naming them by symbol: no price
 * yet, or a price in a currency with no exchange rate (one the ECB doesn't quote), which "no
 * price yet" would misname.
 */
export function leftOutLines(overview: Overview, t: T): string[] {
  const out = overview.groups
    .flatMap((g) => g.lines)
    .filter((l) => !l.sold_out && l.value === null);
  const list = (symbols: string[]) =>
    symbolList(symbols, (l, count) =>
      t("investments.kpi.leftOut.more", { list: l, count }),
    );
  const noPrice = out.filter((l) => l.price === null);
  const currencies = [
    ...new Set(out.flatMap((l) => (l.price ? [l.price.currency] : []))),
  ].sort();
  return [
    ...(noPrice.length
      ? [
          t("investments.kpi.leftOut.noPrice", {
            symbols: list(noPrice.map((l) => l.instrument.symbol)),
          }),
        ]
      : []),
    ...currencies.map((currency) =>
      t("investments.kpi.leftOut.noRate", {
        currencies: currency,
        symbols: list(
          out
            .filter((l) => l.price?.currency === currency)
            .map((l) => l.instrument.symbol),
        ),
      }),
    ),
  ];
}
