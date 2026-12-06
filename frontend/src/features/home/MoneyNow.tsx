import { useId, type ReactNode } from "react";
import { CreditCard, HandCoins, Wallet, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { PAGE_ICONS } from "@/app/navigation";
import { syncableBanks } from "@/features/accounts/syncSummary";
import type { Account } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import type { Overview } from "@/features/investments/api";
import type { NetWorth } from "@/features/networth/api";
import { useFlash } from "@/features/networth/items";
import { ChangeLine, LeftOutTip } from "@/features/networth/NetWorthFigures";
import type { EverydayCash } from "@/features/plan/api";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { CARD, CardRow } from "@/shared/ui/Card";
import { IconTile } from "@/shared/ui/IconTile";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import { totalsByCurrency } from "./balances";
import { InvestmentsFigure } from "./InvestmentsFigure";
import { SyncFreshness } from "./SyncFreshness";

const CELL = "bg-surface p-4 sm:p-5 [container-type:inline-size]";
/** A part of Liquid, under it: one line, label left and figure right. */
const PART = "bg-surface px-4 py-3 sm:px-5";
const HERO_VALUE =
  "whitespace-nowrap text-4xl font-semibold tabular-nums tracking-tight text-text sm:text-5xl";
/** Liquid, the figure the owner reads first after the everyday money; one step smaller in a
 *  narrow cell so a seven-figure amount never wraps. */
const LIQUID_VALUE =
  "whitespace-nowrap text-2xl font-semibold tabular-nums tracking-tight text-text [@container(min-width:18rem)]:text-3xl";
const NETWORTH_VALUE =
  "whitespace-nowrap text-2xl font-semibold tabular-nums tracking-tight text-text";
/** A cell alone on its row of the wealth card takes the whole row. */
const ALONE = "[@container(min-width:36rem)]:col-span-2";

/**
 * Home's money now, most used first: the everyday money as one large figure with Sync (or
 * Cash available, when no account is everyday), then the wealth card: Liquid and Net worth,
 * with Cash available and the investments, Liquid's two parts, beneath them as one-line rows.
 * Each figure carries the icon of the page it comes from.
 * Wide, the two cards sit side by side at equal height; narrow, they stack.
 */
export function MoneyNow({
  accounts,
  everyday,
  investments,
  netWorth,
  planLink,
}: {
  accounts: Account[];
  /** The everyday accounts' cash; the hero when at least one account is everyday. */
  everyday?: EverydayCash;
  /** The household's investments; their cell shows when it holds at least one line. */
  investments?: Overview;
  /** The household's net worth; Liquid and Net worth show once anything is counted. */
  netWorth?: NetWorth;
  /** The Monthly plan page is on: the everyday label (or the hint to set one) links there. */
  planLink: boolean;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const showEveryday = !!everyday && everyday.accounts > 0;
  const showInvestments =
    !!investments && investments.groups.some((g) => g.lines.length > 0);
  const nw = netWorth?.has_data ? netWorth : undefined;

  const hero = showEveryday ? (
    <EverydayHero everyday={everyday} accounts={accounts} link={planLink} />
  ) : (
    // The hint only when the plan said no account is everyday, not when it couldn't say.
    <CashHero accounts={accounts} hint={planLink && everyday !== undefined} />
  );

  // The wealth card's rows: Liquid beside Net worth, then Cash available beside the
  // investments; a cell alone on its row takes all of it.
  type Cell = (span: string) => ReactNode;
  const rows: Cell[][] = [
    nw
      ? [
          (span) => <LiquidCell key="liquid" networth={nw} span={span} />,
          (span) => <NetWorthCell key="networth" networth={nw} span={span} />,
        ]
      : [],
    [
      ...(showEveryday
        ? [
            (span: string) => (
              <CashCell key="cash" accounts={accounts} span={span} />
            ),
          ]
        : []),
      ...(showInvestments
        ? [
            (span: string) => (
              <InvestmentsFigure
                key="investments"
                overview={investments}
                className={span}
              />
            ),
          ]
        : []),
    ],
  ];
  const cells = rows.flatMap((row) =>
    row.map((cell) => cell(row.length === 1 ? ALONE : "")),
  );

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">
        {t("home.money.title")}
      </h2>
      {cells.length === 0 ? (
        hero
      ) : (
        <CardRow cols="2:3">
          {hero}
          <div
            className={`${CARD} overflow-hidden [container-type:inline-size]`}
          >
            {/* gap-px over a border-coloured ground draws the dividers. */}
            <dl className="grid h-full grid-cols-1 gap-px bg-border [@container(min-width:36rem)]:grid-cols-2">
              {cells}
            </dl>
          </div>
        </CardRow>
      )}
    </section>
  );
}

/** The hero card: one figure, large, with the freshness status and Sync at its foot. */
function Hero({
  icon,
  label,
  value,
  note,
  hint,
  freshness,
  testId,
}: {
  testId?: string;
  icon: LucideIcon;
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  hint?: ReactNode;
  freshness: ReactNode;
}) {
  return (
    <dl className={`${CARD} flex h-full flex-col p-4 sm:p-5`}>
      <div data-testid={testId} className="flex flex-1 flex-col gap-1">
        <dt className="flex min-h-6 items-center gap-2 text-sm text-text-muted">
          <IconTile icon={icon} />
          {label}
        </dt>
        <dd className={HERO_VALUE}>{value}</dd>
        {note && <dd className="text-xs text-text-muted">{note}</dd>}
        {hint && <dd className="text-xs text-text-muted">{hint}</dd>}
        {freshness}
      </div>
    </dl>
  );
}

/** The everyday accounts' money: exactly the sum of their balances (no buffer is taken off
 *  on Home), in the household's currency like the plan. Signed, with the danger colour as
 *  the second cue when it is negative. A new value (after a sync) gets one soft highlight. */
function EverydayHero({
  everyday,
  accounts,
  link,
}: {
  everyday: EverydayCash;
  accounts: Account[];
  link: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const flash = useFlash(everyday.total);
  const label = t("home.kpi.everydayLabel");
  const own = accounts.filter((a) => everyday.account_ids.includes(a.id));
  return (
    <Hero
      icon={Wallet}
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
          key={flash.key}
          className={`rounded-sm ${flash.className} ${sign(everyday.total) < 0 ? "text-danger" : ""}`}
        >
          <Sensitive>
            {formatMoney(everyday.total, everyday.currency, locale)}
          </Sensitive>
        </span>
      }
      // As fresh as the everyday accounts; when those are all manual, Sync still refreshes
      // the bank accounts, so the row speaks for those.
      freshness={
        <SyncFreshness
          accounts={syncableBanks(own).length > 0 ? own : accounts}
          all={accounts}
        />
      }
    />
  );
}

/** Cash available as the hero, while no account is everyday. */
function CashHero({ accounts, hint }: { accounts: Account[]; hint: boolean }) {
  const { t } = useTranslation();
  return (
    <Hero
      testId="currency-totals"
      icon={CreditCard}
      label={t("home.kpi.cash")}
      value={<CashTotals accounts={accounts} />}
      note={<CashNote accounts={accounts} />}
      hint={
        hint && (
          <AppLink to="/plan" className="link">
            {t("home.money.markEveryday")}
          </AppLink>
        )
      }
      freshness={<SyncFreshness accounts={accounts} all={accounts} />}
    />
  );
}

/** One total per currency, never a combined figure: finpanel has no rates for balances. */
function CashTotals({ accounts }: { accounts: Account[] }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const totals = totalsByCurrency(accounts);
  return (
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
                  ? t("home.balances.currencyTotal", { currency: g.currency })
                  : undefined
              }
            >
              <Sensitive>{formatMoney(g.total, g.currency, locale)}</Sensitive>
            </span>
          ))}
    </span>
  );
}

/** Only once there is more than one currency, that they are totalled apart. */
function CashNote({ accounts }: { accounts: Account[] }) {
  const { t } = useTranslation();
  return totalsByCurrency(accounts).length > 1
    ? t("home.balances.noConversion")
    : null;
}

function CashCell({ accounts, span }: { accounts: Account[]; span: string }) {
  const { t } = useTranslation();
  return (
    <div data-testid="currency-totals" className={`${PART} ${span}`}>
      <Stat
        layout="row"
        icon={CreditCard}
        label={t("home.kpi.cash")}
        value={<CashTotals accounts={accounts} />}
        note={<CashNote accounts={accounts} />}
      />
    </div>
  );
}

/** Liquid: cash, investments and what is marked liquid, with its change since the last
 *  month end; Cash available and the investments sit under it as its parts. Its label opens the Net worth page and carries the ⓘ when something had no
 *  exchange rate (it covers Net worth beside it too). */
function LiquidCell({ networth, span }: { networth: NetWorth; span: string }) {
  const { t } = useTranslation();
  return (
    <WealthFigure
      span={span}
      networth={networth}
      pick="liquid"
      icon={HandCoins}
      label={
        <>
          <AppLink to="/net-worth" className="link">
            {t("home.kpi.netWorthLiquid")}
          </AppLink>
          <LeftOutTip netWorth={networth} />
        </>
      }
      valueClass={LIQUID_VALUE}
    />
  );
}

function NetWorthCell({
  networth,
  span,
}: {
  networth: NetWorth;
  span: string;
}) {
  const { t } = useTranslation();
  return (
    <WealthFigure
      span={span}
      networth={networth}
      pick="total"
      icon={PAGE_ICONS.networth}
      label={
        <AppLink to="/net-worth" className="link">
          {t("home.kpi.netWorth")}
        </AppLink>
      }
      valueClass={NETWORTH_VALUE}
    />
  );
}

/** A net worth figure: its value (red below zero, one highlight when it changes) and its
 *  change since the last month end. What it counts is said on the Net worth page. */
function WealthFigure({
  span,
  networth,
  pick,
  icon,
  label,
  valueClass,
}: {
  span: string;
  networth: NetWorth;
  pick: "total" | "liquid";
  icon: LucideIcon;
  label: ReactNode;
  valueClass: string;
}) {
  const locale = useLocale();
  const amount = networth[pick];
  const flash = useFlash(amount);
  const change = networth.since_month_end;
  return (
    <div className={`${CELL} ${span}`}>
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="flex min-h-6 items-center gap-1 text-sm text-text-muted">
          <span className="mr-1 flex">
            <IconTile icon={icon} />
          </span>
          {label}
        </dt>
        <dd className={valueClass}>
          <span
            // Remounted on each new figure, so the highlight runs once.
            key={flash.key}
            className={`rounded-sm ${flash.className} ${sign(amount) < 0 ? "text-danger" : ""}`}
          >
            <Sensitive>
              {formatMoney(amount, networth.currency, locale)}
            </Sensitive>
          </span>
        </dd>
        {change && (
          <dd className="text-xs">
            <ChangeLine
              change={change}
              pick={pick}
              currency={networth.currency}
            />
          </dd>
        )}
      </div>
    </div>
  );
}
