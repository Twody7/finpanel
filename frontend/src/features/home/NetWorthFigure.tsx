import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import type { NetWorth } from "@/features/networth/api";
import { useFlash } from "@/features/networth/items";
import { ChangeLine, LeftOutTip } from "@/features/networth/NetWorthFigures";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";

/** The cell decides its layout by its own width: it is a full row on a tablet and a narrow
 *  tall lead from xl. */
const CELL = "bg-surface p-4 sm:p-5 [container-type:inline-size]";
/**
 * Total over its change, then Liquid, stacked; from 32rem (the cell spans the row at 768 and
 * 1024) the Liquid block sits beside the Total block, their rows on shared baselines. Each
 * term and value is placed, so a missing change line never pulls Liquid into its slot.
 * `TALL` is the same below xl; from xl, where the cell is the band's lead spanning both rows,
 * it stays stacked whatever its width: side by side there, the figures would sit in the top
 * quarter of a tall cell.
 */
// Literal strings, so Tailwind finds every class.
const LAYOUT = {
  wide: {
    grid: "grid content-start gap-y-1 [@container(min-width:32rem)]:grid-cols-[auto_auto] [@container(min-width:32rem)]:items-baseline [@container(min-width:32rem)]:justify-start [@container(min-width:32rem)]:gap-x-10",
    totalTerm:
      "[@container(min-width:32rem)]:col-start-1 [@container(min-width:32rem)]:row-start-1",
    total:
      "[@container(min-width:32rem)]:col-start-1 [@container(min-width:32rem)]:row-start-2",
    change:
      "[@container(min-width:32rem)]:col-start-1 [@container(min-width:32rem)]:row-start-3",
    liquidTerm:
      "mt-2 [@container(min-width:32rem)]:col-start-2 [@container(min-width:32rem)]:row-start-1 [@container(min-width:32rem)]:mt-0",
    liquid:
      "[@container(min-width:32rem)]:col-start-2 [@container(min-width:32rem)]:row-start-2",
  },
  tall: {
    grid: "grid content-start gap-y-1 max-xl:[@container(min-width:32rem)]:grid-cols-[auto_auto] max-xl:[@container(min-width:32rem)]:items-baseline max-xl:[@container(min-width:32rem)]:justify-start max-xl:[@container(min-width:32rem)]:gap-x-10",
    totalTerm:
      "max-xl:[@container(min-width:32rem)]:col-start-1 max-xl:[@container(min-width:32rem)]:row-start-1",
    total:
      "max-xl:[@container(min-width:32rem)]:col-start-1 max-xl:[@container(min-width:32rem)]:row-start-2",
    change:
      "max-xl:[@container(min-width:32rem)]:col-start-1 max-xl:[@container(min-width:32rem)]:row-start-3",
    liquidTerm:
      "mt-2 max-xl:[@container(min-width:32rem)]:col-start-2 max-xl:[@container(min-width:32rem)]:row-start-1 max-xl:[@container(min-width:32rem)]:mt-0",
    liquid:
      "max-xl:[@container(min-width:32rem)]:col-start-2 max-xl:[@container(min-width:32rem)]:row-start-2",
  },
} as const;
/**
 * The band's lead figure. A seven-figure Total doesn't fit the tall lead at 1280px with the
 * sidebar pinned at text-3xl, so below 18rem of cell it is one step smaller; it never wraps
 * inside the number.
 */
const TOTAL =
  "whitespace-nowrap text-2xl font-semibold tabular-nums tracking-tight text-text [@container(min-width:18rem)]:text-3xl";
const LIQUID =
  "whitespace-nowrap text-xl font-semibold tabular-nums tracking-tight text-text";

/**
 * What the household is worth today, as the lead cell of Home's band: the Total, how it moved
 * since the last month end, and the Liquid part beneath (or beside, in a wide cell). The label
 * opens the Net worth page and carries the warning ⓘ when something had no exchange rate. A
 * figure below zero keeps its minus sign and is red. A new Total gets one soft highlight.
 */
export function NetWorthFigure({
  networth,
  className,
  tall = false,
}: {
  networth: NetWorth;
  className: string;
  /** The band's tall lead from xl (spanning both rows): stacked there at any width. */
  tall?: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const flash = useFlash(networth.total);
  const change = networth.since_month_end;
  const layout = LAYOUT[tall ? "tall" : "wide"];
  const money = (amount: string) => (
    <Sensitive>{formatMoney(amount, networth.currency, locale)}</Sensitive>
  );
  return (
    <div className={`${CELL} ${className}`}>
      {/* Two term/value groups in one div, Net worth then Liquid, as Stat holds its one. */}
      <div className={layout.grid}>
        <dt
          className={`flex items-center gap-1 text-sm text-text-muted ${layout.totalTerm}`}
        >
          <AppLink to="/net-worth" className="link">
            {t("home.kpi.netWorth")}
          </AppLink>
          <LeftOutTip netWorth={networth} />
        </dt>
        <dd className={`${TOTAL} ${layout.total}`}>
          <span
            // Remounted on each new figure, so the highlight runs once.
            key={flash.key}
            className={`rounded-sm ${flash.className} ${sign(networth.total) < 0 ? "text-danger" : ""}`}
          >
            {money(networth.total)}
          </span>
        </dd>
        {change && (
          <dd className={`text-xs ${layout.change}`}>
            <ChangeLine
              change={change}
              pick="total"
              currency={networth.currency}
            />
          </dd>
        )}
        <dt className={`text-sm text-text-muted ${layout.liquidTerm}`}>
          {t("home.kpi.netWorthLiquid")}
        </dt>
        <dd className={`${LIQUID} ${layout.liquid}`}>
          <span className={sign(networth.liquid) < 0 ? "text-danger" : ""}>
            {money(networth.liquid)}
          </span>
        </dd>
      </div>
    </div>
  );
}
