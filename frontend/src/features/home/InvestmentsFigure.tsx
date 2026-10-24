import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { monthName } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import type { Overview } from "@/features/investments/api";
import {
  leftOutNotes,
  nothingPriced,
} from "@/features/investments/InvestmentsKpis";
import { isMonthEnd, shortDay } from "@/features/investments/units";
import { abs, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";

const CELL = "bg-surface p-4 sm:p-5";

/**
 * What the household's investments are worth today, in its currency, and how that moved since
 * last month's close (or, before the first close, how many holdings there are). The label
 * opens the Investments page. Broker cash is not in it: it is a balance, in Cash available.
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
    // Held, but nothing priced yet: €0.00 is no figure, and the tile says why.
    if (nothingPriced(overview)) return leftOutNotes(overview, t).join(" · ");
    if (!change) {
      // The lines held: one sold out this month is listed on the page, not held.
      const count = overview.groups.reduce(
        (n, g) => n + g.lines.filter((l) => !l.sold_out).length,
        0,
      );
      return t("home.kpi.investmentsHoldings", { count });
    }
    const byDay = !isMonthEnd(change.base_day);
    const base = byDay
      ? { date: shortDay(change.base_day, vocab) }
      : { month: monthName(change.base_day.slice(0, 7), vocab) };
    const moved = sign(change.change);
    // Money put in or taken out is in the change, not the market's doing: said beside it,
    // as the Investments page says it.
    const added = sign(change.added);
    const addedPart =
      added === 0 ? null : (
        <Trans
          i18nKey={
            added > 0 ? "investments.kpi.added" : "investments.kpi.takenOut"
          }
          values={{
            amount: formatMoney(abs(change.added), overview.currency, locale),
          }}
          components={{ amount: <Sensitive>{null}</Sensitive> }}
        />
      );
    if (moved === 0 && !addedPart)
      return t(
        byDay ? "home.kpi.investmentsSameDay" : "home.kpi.investmentsSame",
        base,
      );
    return (
      <>
        <Trans
          i18nKey={
            byDay ? "home.kpi.investmentsSinceDay" : "home.kpi.investmentsSince"
          }
          values={{
            ...base,
            amount: formatMoney(change.change, overview.currency, locale, {
              signDisplay: "exceptZero",
            }),
          }}
          components={{ amount: <Change up={moved > 0} /> }}
        />
        {addedPart && <> · {addedPart}</>}
      </>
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

/** The change's amount, which `Trans` fills in: a gain is green; a fall keeps the body colour
 *  and its minus sign (a dip is not an error). */
function Change({ up, children }: { up: boolean; children?: ReactNode }) {
  return (
    <span className={up ? "text-success" : undefined}>
      <Sensitive>{children}</Sensitive>
    </span>
  );
}
