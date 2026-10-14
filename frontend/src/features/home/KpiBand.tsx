import { useId, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Account } from "@/features/accounts/useAccounts";
import type { Summary } from "@/features/expenses/api";
import { addMonths, monthName } from "@/features/expenses/month";
import type { EverydayCash } from "@/features/plan/api";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import { netTone } from "@/shared/tone";
import { totalsByCurrency } from "./balances";

/**
 * Home's headline figures, as one card divided into cells rather than four look-alike cards:
 * cash available now (the lead figure), then this month's spending, income and net, and the monthly plan's status when it is set up. Month
 * figures that still depend on unsorted entries say so in a badge, with a way to sort them.
 */
export function KpiBand({
  accounts,
  month,
  summary,
  previous,
  plan,
  everyday,
  planLink = false,
}: {
  accounts: Account[];
  month: string;
  /** Absent while expenses are hidden or still loading. */
  summary?: Summary;
  /** Last month's figures, when there is a month to compare with. */
  previous?: { spent: string; income: string; net: string };
  /** The monthly plan's cell (a `PlanFigure`), when that page is on and the plan is set up. */
  plan?: ReactNode;
  /** The everyday accounts' cash; the line shows when at least one account is everyday. */
  everyday?: EverydayCash;
  /** The Monthly plan page is on: the everyday line links to it. */
  planLink?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const totals = totalsByCurrency(accounts);
  const counted = accounts.filter((a) => a.include_in_totals && a.balance);
  const name = monthName(month, vocab);
  const previousName = monthName(addMonths(month, -1), vocab);
  const money = (v: string, signDisplay?: "exceptZero") =>
    formatMoney(v, summary?.currency ?? totals[0]?.currency ?? "EUR", locale, {
      signDisplay,
    });
  const hasMonth =
    !!summary && (summary.booked > 0 || summary.source === "imported");
  const hasUnsorted =
    !!summary && summary.source === "live" && summary.unsorted > 0;

  // Last month's figure as a reference, not a difference: early in a month a "less than
  // September" is true of every partial month and says nothing. Muted, net included: its
  // colour belongs to this month's figure.
  const comparison = (key: "spent" | "income" | "net") => {
    const value = previous?.[key];
    if (!hasMonth || value === undefined) return undefined;
    if (key !== "net" && sign(value) === 0) return undefined;
    return (
      <Trans
        i18nKey="home.kpi.previous"
        values={{
          month: previousName,
          amount: money(value, key === "net" ? "exceptZero" : undefined),
        }}
        components={{ amount: <Sensitive>{null}</Sensitive> }}
      />
    );
  };

  return (
    <section aria-labelledby={headingId} className={`${CARD} overflow-hidden`}>
      <h2 id={headingId} className="sr-only">
        {t("home.kpi.title")}
      </h2>
      {/* gap-px over a border-coloured ground draws the dividers at every breakpoint. */}
      {/* Phone: cash and spent full width, income and net share a row. */}
      <dl
        className={`grid grid-cols-2 gap-px bg-border ${
          plan
            ? "xl:grid-cols-[1.4fr_1fr_1fr_1fr_1fr]"
            : "xl:grid-cols-[1.4fr_1fr_1fr_1fr]"
        }`}
      >
        <div
          data-testid="currency-totals"
          className="col-span-2 bg-surface p-4 sm:col-span-1 sm:p-5 xl:col-span-1"
        >
          <Stat
            emphasis
            label={t("home.kpi.cash")}
            value={
              <span className="flex flex-col">
                {totals.length === 0
                  ? "—"
                  : totals.map((g) => (
                      <span
                        key={g.currency}
                        // A negative total keeps its minus sign; the colour is the second cue.
                        className={sign(g.total) < 0 ? "text-danger" : ""}
                        aria-label={
                          totals.length > 1
                            ? t("home.balances.currencyTotal", {
                                currency: g.currency,
                              })
                            : undefined
                        }
                      >
                        <Sensitive>
                          {formatMoney(g.total, g.currency, locale)}
                        </Sensitive>
                      </span>
                    ))}
              </span>
            }
            note={
              <span className="flex flex-col gap-1">
                <span>
                  {/* A permanent note about a problem the household does not have is noise,
                      so it only appears once there is more than one currency to not add up. */}
                  {totals.length > 1
                    ? t("home.balances.noConversion")
                    : t("home.kpi.accounts", { count: counted.length })}
                </span>
                {everyday && everyday.accounts > 0 && (
                  <EverydayLine everyday={everyday} link={planLink} />
                )}
              </span>
            }
          />
        </div>
        {(["spent", "income", "net"] as const).map((key) => (
          <div
            key={key}
            className={`bg-surface p-4 sm:p-5 ${key === "spent" ? "col-span-2 sm:col-span-1" : ""}`}
          >
            <Stat
              label={t(`home.kpi.${key}`, { month: name })}
              value={
                hasMonth ? (
                  // Net takes its tone (green in, red out); spent and income stay neutral.
                  <span
                    className={
                      key === "net" ? netTone(summary!.net) : undefined
                    }
                  >
                    <Sensitive>
                      {money(
                        summary![key],
                        key === "net" ? "exceptZero" : undefined,
                      )}
                    </Sensitive>
                  </span>
                ) : (
                  "—"
                )
              }
              note={
                !summary
                  ? undefined
                  : !hasMonth
                    ? t("home.kpi.nothingYet")
                    : comparison(key)
              }
            />
          </div>
        ))}
        {plan}
      </dl>
      {(hasUnsorted || (summary && summary.other_currency > 0)) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2.5 text-sm text-text-muted sm:px-5">
          {hasUnsorted && (
            <>
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-warning"
              />
              <AppLink to="/expenses" search={{ month }} className="link">
                {t("home.kpi.toSort", { count: summary!.unsorted })}
              </AppLink>
            </>
          )}
          {summary && summary.other_currency > 0 && (
            <span>
              {t("expenses.summary.otherCurrency", {
                count: summary.other_currency,
              })}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** An amount of the everyday line: signed, with the danger colour as the second cue when it
 *  is negative, and blurred (neutral) under Hide amounts. */
function EverydayAmount({
  value,
  children,
}: {
  value: string;
  children?: ReactNode;
}) {
  return (
    <span className={sign(value) < 0 ? "text-danger" : undefined}>
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

/** The everyday accounts' part of Cash available, and what is left once their buffers stay
 *  put (only when there are buffers). In the household's currency, like the plan. Each
 *  segment keeps together, so a narrow cell wraps at the separator, never inside an amount. */
function EverydayLine({
  everyday,
  link,
}: {
  everyday: EverydayCash;
  link: boolean;
}) {
  const locale = useLocale();
  const money = (v: string) => formatMoney(v, everyday.currency, locale);
  const text = (
    <>
      <span className="whitespace-nowrap">
        <Trans
          i18nKey="home.kpi.everyday"
          values={{ amount: money(everyday.total) }}
          components={{ amount: <EverydayAmount value={everyday.total} /> }}
        />
      </span>
      {sign(everyday.buffers) > 0 && (
        <>
          {" · "}
          <span className="whitespace-nowrap">
            <Trans
              i18nKey="home.kpi.afterBuffers"
              values={{ amount: money(everyday.after_buffers) }}
              components={{
                amount: <EverydayAmount value={everyday.after_buffers} />,
              }}
            />
          </span>
        </>
      )}
    </>
  );
  return link ? (
    <AppLink to="/plan" className="link">
      {text}
    </AppLink>
  ) : (
    <span>{text}</span>
  );
}
