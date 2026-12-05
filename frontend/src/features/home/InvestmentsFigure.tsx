import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { PAGE_ICONS } from "@/app/navigation";
import { useLocale } from "@/features/household/useLocale";
import type { Overview } from "@/features/investments/api";
import {
  ChangeAmount,
  ChangePct,
  StartTip,
} from "@/features/investments/ChangeFigure";
import { nothingPriced } from "@/features/investments/InvestmentsKpis";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";

/** A part of Liquid, under it: one line, label left and figure right. */
const CELL = "bg-surface px-4 py-3 sm:px-5";

/**
 * What the household's investments are worth today, in its currency, and how that moved over
 * the last 30 days: "+€1,234.56 ▲ 2.1% · last 30 days", the % being the market's part, with
 * the money put in, in its tooltip (or, before the first valuation, how many holdings there are).
 * It says "last 30 days" even when the history is shorter: an ⓘ then says from when.
 * The label opens the Investments page. Broker cash is not in it: it is a balance, in Cash
 * available.
 */
export function InvestmentsFigure({
  overview,
  className,
}: {
  overview: Overview;
  className: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const change = overview.last_30_days;

  const note = () => {
    // Held, but nothing priced yet: €0.00 is no figure.
    if (nothingPriced(overview)) return t("home.kpi.investmentsWaiting");
    if (!change) {
      // The lines held: one sold out this month is listed on the page, not held.
      const count = overview.groups.reduce(
        (n, g) => n + g.lines.filter((l) => !l.sold_out).length,
        0,
      );
      return t("home.kpi.investmentsHoldings", { count });
    }
    if (sign(change.change) === 0 && sign(change.added) === 0)
      return (
        <span className="inline-flex items-center gap-1">
          {t("home.kpi.investmentsSame")}
          <StartTip change={change} period="last30" />
        </span>
      );
    return (
      <Trans
        i18nKey="home.kpi.investmentsLast30"
        values={{
          amount: formatMoney(change.change, overview.currency, locale, {
            signDisplay: "exceptZero",
          }),
        }}
        components={{
          amount: <ChangeAmount change={change} />,
          pct: (
            <ChangePct
              change={change}
              currency={overview.currency}
              size="note"
              period="last30"
            />
          ),
        }}
      />
    );
  };

  return (
    <div className={`${CELL} ${className}`}>
      <Stat
        layout="row"
        icon={PAGE_ICONS.investments}
        label={
          <AppLink to="/investments" className="link">
            {t("home.kpi.investments")}
          </AppLink>
        }
        value={
          <Sensitive>
            {formatMoney(overview.worth, overview.currency, locale)}
          </Sensitive>
        }
        note={note()}
      />
    </div>
  );
}
