import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import type { Overview } from "@/features/investments/api";
import { ChangeAmount, ChangePct } from "@/features/investments/ChangeFigure";
import { nothingPriced } from "@/features/investments/InvestmentsKpis";
import { isLast30, shortDay } from "@/features/investments/units";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";

const CELL = "bg-surface p-4 sm:p-5";

/**
 * What the household's investments are worth today, in its currency, and how that moved over
 * the last 30 days: "+€1,234.56 ▲ 2.1% · last 30 days", the % being the market's part, with
 * what was added in its tooltip (or, before the first valuation, how many holdings there are).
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
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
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
    const full = isLast30(change.base_day, new Date());
    const date = shortDay(change.base_day, vocab);
    if (sign(change.change) === 0 && sign(change.added) === 0)
      return t(
        full ? "home.kpi.investmentsSame" : "home.kpi.investmentsSameDay",
        { date },
      );
    return (
      <Trans
        i18nKey={
          full ? "home.kpi.investmentsLast30" : "home.kpi.investmentsSinceDay"
        }
        values={{
          date,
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
            />
          ),
        }}
      />
    );
  };

  return (
    <div className={`${CELL} ${className}`}>
      <Stat
        nowrap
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
