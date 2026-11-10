import { useId, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Account } from "@/features/accounts/useAccounts";
import type { Summary } from "@/features/expenses/api";
import { addMonths, monthName } from "@/features/expenses/month";
import type { Overview } from "@/features/investments/api";
import type { NetWorth } from "@/features/networth/api";
import type { EverydayCash } from "@/features/plan/api";
import { PlanFigure } from "@/features/plan/PlanFigure";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { CARD } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import { netTone } from "@/shared/tone";
import { householdAccounts, totalsByCurrency } from "./balances";
import { InvestmentsFigure } from "./InvestmentsFigure";
import { NetWorthFigure } from "./NetWorthFigure";
import { SyncFreshness } from "./SyncFreshness";

/** A "money now" cell (cash available, the everyday money, the investments, the plan) that
 *  sits beside another on a tablet and takes its share of a row from lg. */
const PAIRED = "col-span-2 sm:col-span-1";

/**
 * Each cell's grid classes, by how many "money now" cells show (1 to 4): Cash available, then
 * the everyday money, the investments and the plan when those are set up. Literal strings, so
 * Tailwind finds every class. `money` is by position, in the band's order. Phone: two columns,
 * every money cell full width. Tablet: money cells two to a row, an odd last one across the
 * row. From lg, two rows of figures ("money now", then "this month"); from 3xl, one row with
 * Cash available as the lead.
 */
const SPANS = {
  // Cash alone: income and net keep the default single column.
  1: {
    grid: "xl:grid-cols-[1.4fr_1fr_1fr_1fr]",
    money: ["col-span-2 sm:col-span-1 xl:col-span-1"],
    spent: "col-span-2 sm:col-span-1",
    pair: "",
  },
  2: {
    grid: "lg:grid-cols-6 3xl:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))]",
    money: [
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
    ],
    spent: "col-span-2 lg:col-span-2 3xl:col-span-1",
    pair: "lg:col-span-2 3xl:col-span-1",
  },
  3: {
    grid: "lg:grid-cols-6 3xl:grid-cols-[1.4fr_repeat(5,minmax(0,1fr))]",
    money: [
      `${PAIRED} lg:col-span-2 3xl:col-span-1`,
      `${PAIRED} lg:col-span-2 3xl:col-span-1`,
      "col-span-2 lg:col-span-2 3xl:col-span-1",
    ],
    spent: "col-span-2 lg:col-span-2 3xl:col-span-1",
    pair: "lg:col-span-2 3xl:col-span-1",
  },
  // Twelve tracks from lg: four money cells of three, three month cells of four.
  4: {
    grid: "lg:grid-cols-12 3xl:grid-cols-[1.4fr_repeat(6,minmax(0,1fr))]",
    money: [
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
      `${PAIRED} lg:col-span-3 3xl:col-span-1`,
    ],
    spent: "col-span-2 lg:col-span-4 3xl:col-span-1",
    pair: "lg:col-span-4 3xl:col-span-1",
  },
} as const;

/**
 * The spans when Net worth shows, by how many other "money now" cells show (1 to 4): Net worth
 * is then the band's lead, before Cash available. With one, a single row from xl. With two or
 * more, from xl Net worth is a tall lead spanning both rows on the left, the money cells fill
 * the first row of twelve tracks beside it and the month cells the second (auto-placement
 * fills row 1, then row 2, beside the lead); 4.2fr is 1.4 times a three-track cell, today's
 * lead ratio. From 3xl the lead narrows to 2.6fr: its figures stay stacked (`tall`), so the
 * width goes to the cells beside it. Eight cells in one row don't fit at 1800px, so 3xl keeps
 * the two rows. Below xl, Net worth takes a full row and the rest keep today's phone and
 * tablet order.
 */
const TALL_LEAD = {
  grid: "lg:grid-cols-12 xl:grid-cols-[4.2fr_repeat(12,minmax(0,1fr))] 3xl:grid-cols-[2.6fr_repeat(12,minmax(0,1fr))]",
  networth: "col-span-2 lg:col-span-12 xl:col-span-1 xl:row-span-2",
  tall: true,
  spent: "col-span-2 lg:col-span-4",
  pair: "lg:col-span-4",
} as const;

const SPANS_NW = {
  1: {
    grid: "lg:grid-cols-6 xl:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))]",
    networth: "col-span-2 lg:col-span-3 xl:col-span-1",
    tall: false,
    money: ["col-span-2 sm:col-span-1 lg:col-span-3 xl:col-span-1"],
    spent: "col-span-2 sm:col-span-1 lg:col-span-2 xl:col-span-1",
    pair: "lg:col-span-2 xl:col-span-1",
  },
  2: {
    ...TALL_LEAD,
    money: [`${PAIRED} lg:col-span-6`, `${PAIRED} lg:col-span-6`],
  },
  3: {
    ...TALL_LEAD,
    money: [
      `${PAIRED} lg:col-span-4`,
      `${PAIRED} lg:col-span-4`,
      "col-span-2 lg:col-span-4",
    ],
  },
  4: {
    ...TALL_LEAD,
    money: [
      `${PAIRED} lg:col-span-3`,
      `${PAIRED} lg:col-span-3`,
      `${PAIRED} lg:col-span-3`,
      `${PAIRED} lg:col-span-3`,
    ],
  },
} as const;

type MoneyCell = "cash" | "everyday" | "investments" | "plan";

const CELL = "bg-surface p-4 sm:p-5";

/**
 * Home's headline figures, as one card divided into cells rather than look-alike cards: the
 * money there is now (net worth, the lead figure, once anything is counted; cash available,
 * the lead without it; then the everyday accounts' money, the investments and the monthly
 * plan's status when those are set up), then this month's spending, income and net. Month
 * figures that still depend on unsorted entries say so, with a way to sort them.
 */
export function KpiBand({
  accounts,
  month,
  summary,
  previous,
  plan,
  everyday,
  investments,
  netWorth,
  planLink = false,
}: {
  accounts: Account[];
  month: string;
  /** Absent while expenses are hidden or still loading. */
  summary?: Summary;
  /** Last month's figures, when there is a month to compare with. */
  previous?: { spent: string; income: string; net: string };
  /** Show the monthly plan's cell: that page is on and the plan is set up (or loading). */
  plan?: boolean;
  /** The everyday accounts' cash; its cell shows when at least one account is everyday. */
  everyday?: EverydayCash;
  /** The household's investments; their cell shows when it holds at least one line. */
  investments?: Overview;
  /** The household's net worth; its cell leads the band once anything is counted. */
  netWorth?: NetWorth;
  /** The Monthly plan page is on: the everyday label links to it. */
  planLink?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const totals = totalsByCurrency(accounts);
  // The accounts Cash available sums; freshness still covers every account (a child's bank
  // syncs too).
  const counted = householdAccounts(accounts).filter((a) => a.balance);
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
  const showEveryday = !!everyday && everyday.accounts > 0;
  // How fresh the money is, with Sync: under the everyday figure, which it is about; else
  // under Cash available, as fresh as every bank account.
  const freshness = (of: Account[]) => (
    <SyncFreshness accounts={of} all={accounts} />
  );
  const showInvestments =
    !!investments && investments.groups.some((g) => g.lines.length > 0);
  // The "money now" cells that show, in the band's order; each takes its position's span.
  const moneyCells = (
    [
      ["cash", true],
      ["everyday", showEveryday],
      ["investments", showInvestments],
      ["plan", !!plan],
    ] as const
  )
    .filter(([, shown]) => shown)
    .map(([cell]) => cell);
  // Net worth leads once anything is counted; before that the band is as it was.
  const lead = netWorth?.has_data ? netWorth : undefined;
  const leadSpans = lead
    ? SPANS_NW[moneyCells.length as keyof typeof SPANS_NW]
    : undefined;
  const spans = leadSpans ?? SPANS[moneyCells.length as keyof typeof SPANS];
  const span = (cell: MoneyCell) => spans.money[moneyCells.indexOf(cell)] ?? "";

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
      {/* Phone: every cell full width but income and net, which share a row. */}
      <dl className={`grid grid-cols-2 gap-px bg-border ${spans.grid}`}>
        {lead && leadSpans && (
          <NetWorthFigure
            networth={lead}
            className={leadSpans.networth}
            tall={leadSpans.tall}
          />
        )}
        <div
          data-testid="currency-totals"
          className={`${CELL} ${span("cash")}`}
        >
          <Stat
            // Net worth takes the lead when it shows.
            emphasis={!lead}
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
            // A permanent note about a problem the household does not have is noise, so it
            // only appears once there is more than one currency to not add up.
            note={
              totals.length > 1
                ? t("home.balances.noConversion")
                : t("home.kpi.accounts", { count: counted.length })
            }
            extra={!showEveryday && freshness(accounts)}
          />
        </div>
        {showEveryday && (
          <EverydayFigure
            everyday={everyday}
            link={planLink}
            className={span("everyday")}
            freshness={freshness(
              accounts.filter((a) => everyday.account_ids.includes(a.id)),
            )}
          />
        )}
        {showInvestments && (
          <InvestmentsFigure
            overview={investments}
            className={span("investments")}
          />
        )}
        {plan && <PlanFigure className={span("plan")} />}
        {(["spent", "income", "net"] as const).map((key) => (
          <div
            key={key}
            className={`${CELL} ${key === "spent" ? spans.spent : spans.pair}`}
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

/** The everyday accounts' money: exactly the sum of their balances (no buffer is taken off
 *  on Home), in the household's currency like the plan. Signed, with the danger colour as
 *  the second cue when it is negative. A new value (after a sync) gets one soft highlight,
 *  never a count-up or a dimmed "old" figure: the old balance stays true until then. */
function EverydayFigure({
  everyday,
  link,
  className,
  freshness,
}: {
  everyday: EverydayCash;
  link: boolean;
  className: string;
  freshness: ReactNode;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const label = t("home.kpi.everydayLabel");
  // Adjusted while rendering rather than in an effect: the highlight starts with the value.
  const [shown, setShown] = useState(everyday.total);
  const [changes, setChanges] = useState(0);
  if (shown !== everyday.total) {
    setShown(everyday.total);
    setChanges(changes + 1);
  }
  return (
    <div className={`${CELL} ${className}`}>
      <Stat
        label={
          link ? (
            <AppLink to="/plan" className="link">
              {label}
            </AppLink>
          ) : (
            label
          )
        }
        value={
          <span
            // Remounted on each change, so the highlight runs once per new value.
            key={changes}
            className={`rounded-sm ${
              changes > 0 ? "motion-safe:animate-value-flash" : ""
            } ${sign(everyday.total) < 0 ? "text-danger" : ""}`}
          >
            <Sensitive>
              {formatMoney(everyday.total, everyday.currency, locale)}
            </Sensitive>
          </span>
        }
        note={t("home.kpi.everydayAccounts", { count: everyday.accounts })}
        extra={freshness}
      />
    </div>
  );
}
