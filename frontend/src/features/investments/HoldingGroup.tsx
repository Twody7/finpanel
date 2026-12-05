import { useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertCircle, Link2 } from "lucide-react";
import { useActiveChildren } from "@/features/children/api";
import { RowMenu } from "@/features/expenses/transactions/RowMenu";
import { useLocale } from "@/features/household/useLocale";
import { abs, compare, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useRowOpen } from "@/shared/ui/rowOpen";
import type { Group, Line } from "./api";
import { Arrow, toneOf } from "./ChangeFigure";
import { compareUnits } from "./entryForm";
import type { MenuAction } from "./HoldingDialog";
import { IconBadge, InstrumentLogo } from "./InstrumentLogo";
import { useOwner } from "./owner";
import {
  age,
  closeAge,
  DAY_SLOT,
  formatPct,
  formatPrice,
  isToday,
  KIND_ICON,
  KIND_TINT,
  lineUnits,
  shortDay,
  weekDay,
  when,
} from "./units";

/**
 * The table's grid from 52rem of its own width (container query on the Holdings table):
 * Holding, Units, Price, Value, Actions. Every row group and row is a subgrid of it, so the
 * columns line up across the kinds.
 */
export const WIDE_GRID =
  "[@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-[minmax(18rem,1fr)_repeat(3,auto)_auto] [@container(min-width:52rem)]:gap-x-6";
/** How many columns the table has: a row of one cell across them all says so. */
export const COLUMNS = 5;
export const SUBGRID =
  "[@container(min-width:52rem)]:col-span-full [@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-subgrid [@container(min-width:52rem)]:gap-x-6";

// Below 52rem a line stacks: the holding (its logo, then its ticker and name, "12 × €100.00",
// and its market and accounts) on the left, the value on the right. The buttons take a line of
// their own on a phone; from 36rem they sit on the right, under the value, level with the
// accounts. From 52rem it takes the table's columns. Cells align to the top, so whatever
// grows grows downward. No row gap: a cell that is there sets its own space, so an empty one
// (an archived line has no buttons) leaves none.
const ROW = `grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 border-t border-border px-4 py-2.5 transition-colors hover:bg-surface-subtle/40 [grid-template-areas:'id_value'_'actions_actions'] [@container(min-width:36rem)]:[grid-template-areas:'id_value'_'id_actions'] sm:px-5 ${SUBGRID} [@container(min-width:52rem)]:[grid-template-areas:none] [@container(min-width:52rem)]:items-center`;
/**
 * Buy, Sell and ⋯ always in the same three slots, so no button moves from row to row: a
 * missing one leaves its slot empty. On a phone, a line of their own, right-aligned; from
 * 36rem under the value, level with the accounts; from 52rem their own column.
 */
const ACTIONS =
  "mt-1.5 grid grid-cols-[minmax(3.5rem,auto)_minmax(3.5rem,auto)_2rem] justify-end gap-2 [@container(min-width:36rem)]:self-end [@container(min-width:52rem)]:mt-0 [@container(min-width:52rem)]:min-w-[10rem] [@container(min-width:52rem)]:self-auto";

/** A column cell on the table's grid; `area` is its place in the stacked layout. */
const AT_WIDE = "[@container(min-width:52rem)]:[grid-area:auto]";
/** The Units and Price cells: for screen readers only while stacked (the holding's second
 *  line shows them), a column from 52rem. Same cells, same order, at every width. */
const WIDE_ONLY =
  "sr-only [@container(min-width:52rem)]:not-sr-only [@container(min-width:52rem)]:text-right";

export type LineHandlers = {
  onBuy: (line: Line) => void;
  onSell: (line: Line) => void;
  onMenu: (line: Line, action: MenuAction) => void;
  onRelist: (line: Line) => void;
  /** Opens the line's view (a click on the line, or its ticker and name). */
  onView: (line: Line) => void;
  /** Where each line's opener button is kept, by instrument id: focus goes back there. */
  openers: Map<string, HTMLButtonElement>;
  /** Whether an account the line is held in is archived (known once accounts load). */
  isArchived: (accountId: string) => boolean;
  /** Whether it is synced from Kraken: its units change only there. */
  isExchange: (accountId: string) => boolean;
};

/** One kind's lines: a row group headed by the kind (an h3) and its total, under Value. */
export function HoldingGroup({
  group,
  currency,
  ...handlers
}: {
  group: Group;
  /** The base currency the values are in. */
  currency: string;
} & LineHandlers) {
  const { t } = useTranslation();
  const locale = useLocale();
  return (
    <div role="rowgroup" className={SUBGRID}>
      <div
        role="row"
        className={`border-t border-border bg-surface-subtle/60 px-4 py-2 text-sm font-semibold text-text sm:px-5 ${SUBGRID}`}
      >
        <div
          role="rowheader"
          aria-colspan={COLUMNS}
          className={`flex items-center justify-between gap-4 ${SUBGRID}`}
        >
          {/* The kind's badge (its icon in its colour's tint) ties the table to By kind. */}
          <span className="flex items-center gap-2">
            <IconBadge
              icon={KIND_ICON[group.kind]}
              tint={KIND_TINT[group.kind]}
              size="xs"
            />
            <h3>{t(`investments.kinds.${group.kind}`)}</h3>
          </span>
          <span className="whitespace-nowrap text-right tabular-nums [@container(min-width:52rem)]:col-start-4">
            <Sensitive>{formatMoney(group.value, currency, locale)}</Sensitive>
          </span>
        </div>
      </div>
      {group.lines.map((line) => (
        <HoldingLine
          key={line.instrument.id}
          line={line}
          currency={currency}
          {...handlers}
        />
      ))}
    </div>
  );
}

/**
 * What a line is and lets a person do, worked out once for its row and its view: whether it
 * is Kraken's alone, whether History, Sell and Edit units are offered, and why it has no
 * worth to show (nothing held yet, or no rate to count it with).
 */
export function useLineFacts(
  line: Line,
  isArchived: (accountId: string) => boolean,
  isExchange: (accountId: string) => boolean,
) {
  const owner = useOwner();
  const children = useActiveChildren();
  const sharing = !owner && children.length > 0;
  const soldOut = line.sold_out;
  // Kraken's coins are found by Kraken's code and never moved to another listing (Ruling 97):
  // another market is only offered where some units were entered by hand.
  const fromKraken =
    line.accounts.length > 0 &&
    line.accounts.every((a) => isExchange(a.account_id));
  // A code Kraken reports that no price source knows: a line named after it, never priced.
  const unknownAsset = fromKraken && line.instrument.kind === "other";
  const byHand = line.accounts.some((a) => a.by_hand);
  // History reads the entries, so it is there whenever any were recorded by hand: in an open
  // account, a sold-out line, or an archived account (read-only there). Sell needs units held
  // by hand in an open account; Edit units an open by-hand account. On the household's page,
  // while there are children, a line sold out keeps Edit units: units given wholly to a child
  // can be moved back.
  const readable =
    byHand || soldOut || line.accounts.some((a) => isArchived(a.account_id));
  const canSell =
    !soldOut &&
    line.accounts.some((a) => a.by_hand && compareUnits(a.units, "0") > 0);
  const canEdit = byHand && (!soldOut || sharing);
  // Only units still to come: nothing is held yet, so there is no value to show. Units at
  // their own scale: 0.00005 of a coin is something.
  const notYet = compareUnits(line.units, "0") === 0 && !!line.upcoming;
  // Priced, but not in the base currency: no rate to count it with.
  const noRate = line.value === null && line.price !== null && !soldOut;
  return {
    fromKraken,
    unknownAsset,
    byHand,
    readable,
    canSell,
    canEdit,
    notYet,
    noRate,
  };
}

/**
 * A line's price as its row shows it: the amount, when it is from, its age once stale, and
 * the day's move (Rulings 45, 48), with what screen readers hear in their place.
 */
export function useLinePrice(line: Line, now: Date) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const { price } = line;
  const soldOut = line.sold_out;
  // When the price is from, said once per line for screen readers and on hover. A close is
  // the day it closed, not the UTC second it was stored under.
  const priceWhen = price ? when(price.as_of, now, vocab, locale) : null;
  const priceFrom = !price
    ? undefined
    : price.is_close
      ? t("investments.line.priceFrom.close", {
          date: weekDay(price.day, vocab),
        })
      : t(`investments.line.priceFrom.${priceWhen!.kind}`, priceWhen!);
  const staleAge =
    !price?.stale || soldOut
      ? null
      : price.is_close
        ? closeAge(price.day, now)
        : age(price.as_of, now);
  const staleBadge = staleAge && (
    <span title={priceFrom}>
      <Badge tone="warning">
        {t(`investments.line.age.${staleAge.unit}`, { count: staleAge.count })}
      </Badge>
    </span>
  );
  const priceText = price
    ? formatPrice(price.amount, price.currency, locale)
    : null;

  // The day's move (Rulings 45, 48): a "▲ 1.2%" beside it, judged on
  // the 1-decimal rounding shown, so the two always agree. None on a stale price (an old
  // day's move), a line sold out, or without a previous price.
  const dayPct =
    price && !price.stale && !soldOut ? price.day_change_pct : null;
  const dayDir =
    dayPct === null
      ? null
      : compare(abs(dayPct), "0.05") < 0
        ? 0
        : sign(dayPct);
  const dayTone =
    dayDir === null ? "" : dayDir === 0 ? "text-text-muted" : toneOf(dayDir);
  const dayMove =
    dayPct === null ? null : (
      <>
        {dayDir !== 0 && <Arrow up={dayDir! > 0} />}
        {formatPct(abs(dayPct), locale, { decimals: 1 })}
      </>
    );
  // Said with the price for screen readers: "Up 1.2% today", or the day it is from.
  const daySaid =
    dayPct === null
      ? null
      : t(
          `investments.line.day.${dayDir! > 0 ? "up" : dayDir! < 0 ? "down" : "flat"}${
            isToday(price!.day, now) ? "" : "On"
          }`,
          {
            pct: formatPct(abs(dayPct), locale, { decimals: 1 }),
            date: weekDay(price!.day, vocab),
          },
        );
  const priceSaid = daySaid
    ? t("investments.line.priceSr", { priceFrom, move: daySaid })
    : priceFrom;
  return {
    priceText,
    priceFrom,
    staleBadge,
    dayMove,
    dayTone,
    daySaid,
    priceSaid,
  };
}

/** A line's units still to come ("+2 from 25 Oct"), blurred under "Hide amounts". */
export function Upcoming({ line }: { line: Line }) {
  const { i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  if (!line.upcoming) return null;
  return (
    <Trans
      i18nKey="investments.line.upcoming"
      values={{
        units: lineUnits(
          line.upcoming.units,
          line.instrument.kind,
          locale,
          "exceptZero",
        ),
        day: shortDay(line.upcoming.day, vocab),
      }}
      components={{ units: <Sensitive>{null}</Sensitive> }}
    />
  );
}

function HoldingLine({
  line,
  currency,
  onBuy,
  onSell,
  onMenu,
  onRelist,
  onView,
  openers,
  isArchived,
  isExchange,
}: { line: Line; currency: string } & LineHandlers) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [menuOpen, setMenuOpen] = useState(false);
  const now = new Date();
  const { instrument, price } = line;
  const name = instrument.name;
  // Held no more: listed, muted, for a month after its last entry, so History can still undo a
  // mistaken sale. Its figures say nothing of today's worth.
  const soldOut = line.sold_out;
  const muted = soldOut ? "text-text-muted" : "text-text";
  const { unknownAsset, byHand, readable, canSell, notYet, noRate } =
    useLineFacts(line, isArchived, isExchange);
  // The ticker leads the line; the market leads the one under it. A coin's "exchange" is its
  // price source, and an unknown code's is Kraken, which its account already says.
  const market =
    instrument.kind === "crypto" || unknownAsset
      ? null
      : instrument.exchange_name;
  // A name that only repeats the ticker (Kraken's unknown codes) is left out.
  const showName =
    name.trim().toLowerCase() !== instrument.symbol.trim().toLowerCase();
  const units = (
    <Sensitive>{lineUnits(line.units, instrument.kind, locale)}</Sensitive>
  );
  // A unit count like any other: blurred under "Hide amounts".
  const upcoming = line.upcoming ? <Upcoming line={line} /> : null;
  const { priceText, priceFrom, staleBadge, dayMove, dayTone, priceSaid } =
    useLinePrice(line, now);

  const named = { name, symbol: instrument.symbol };
  // Edit units is the view's pencil (row view dialog, owner's answer B): the menu keeps History.
  const menu = readable
    ? [
        {
          label: t("investments.line.history"),
          onSelect: () => onMenu(line, "history"),
        },
      ]
    : [];
  const view = () => {
    setMenuOpen(false);
    onView(line);
  };
  // A click anywhere on the line but its buttons opens its view (spec §4.1).
  const rowOpen = useRowOpen(view);
  const actions = line.can_buy_more || canSell || menu.length > 0;

  return (
    <>
      <div role="row" className={`${ROW} cursor-pointer`} {...rowOpen}>
        {/* The holding: its logo, its ticker and name, then (stacked only, shown to the eye)
          units × price, then its market and the accounts it is held in. */}
        <div
          role="cell"
          className={`flex min-w-0 items-start gap-3 [grid-area:id] ${AT_WIDE} [@container(min-width:52rem)]:items-center`}
        >
          <InstrumentLogo instrument={instrument} size="md" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-baseline gap-2">
              {/* The line's one opener (its ticker and name), styled as the text it
                  replaces. Never cut: only a code longer than the column wraps, and the
                  name gives way. */}
              <button
                type="button"
                aria-haspopup="dialog"
                ref={(el) => {
                  if (el) openers.set(instrument.id, el);
                  else openers.delete(instrument.id);
                }}
                onClick={view}
                className="flex min-w-0 max-w-full items-baseline gap-2 rounded-sm text-left"
              >
                <span
                  translate="no"
                  className={`max-w-full shrink-0 break-all text-sm font-semibold ${muted}`}
                >
                  {instrument.symbol}
                </span>
                {showName && (
                  <>
                    {/* The space outside the hidden comma: kept in the button's name. */}
                    <span className="sr-only">,</span>{" "}
                    <span
                      title={name}
                      className="min-w-0 truncate text-sm text-text-muted"
                    >
                      {name}
                    </span>
                  </>
                )}
              </button>
              {soldOut && (
                <span
                  title={t("investments.line.soldOutHint")}
                  className="shrink-0 self-center"
                >
                  <Badge>{t("investments.line.soldOut")}</Badge>
                  <span className="sr-only">
                    {" "}
                    {t("investments.line.soldOutHint")}
                  </span>
                </span>
              )}
            </div>
            <div
              aria-hidden="true"
              className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-muted [@container(min-width:52rem)]:hidden"
            >
              <span className="tabular-nums">
                {units}
                {priceText ? (
                  <>
                    {" "}
                    {/* The price and its move never part across lines. */}
                    <span className="whitespace-nowrap">
                      × {priceText}
                      {dayMove && (
                        <>
                          {" "}
                          <span className={`font-medium ${dayTone}`}>
                            {dayMove}
                          </span>
                        </>
                      )}
                    </span>
                  </>
                ) : (
                  <> · {t("investments.line.noPrice")}</>
                )}
                {upcoming && <> · {upcoming}</>}
              </span>
              {staleBadge}
            </div>
            <div className="text-xs text-text-muted">
              {market && (
                <>
                  <span translate="no">{market}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="sr-only">, </span>
                </>
              )}
              <Accounts
                line={line}
                isArchived={isArchived}
                isExchange={isExchange}
              />
            </div>
          </div>
        </div>

        <div
          role="cell"
          className={`${WIDE_ONLY} text-sm tabular-nums ${muted}`}
        >
          {units}
          {upcoming && (
            <span className="block text-xs text-text-muted">{upcoming}</span>
          )}
        </div>

        <div
          role="cell"
          className={`${WIDE_ONLY} text-sm tabular-nums ${muted}`}
        >
          {priceText ? (
            <>
              <span className="inline-flex items-baseline justify-end gap-1.5 whitespace-nowrap">
                <span title={priceFrom}>{priceText}</span>
                {/* A fixed slot, empty without a move, so every price's right edge lines
                    up down the column. */}
                <span
                  aria-hidden="true"
                  data-day-move=""
                  className={`inline-block ${DAY_SLOT} whitespace-nowrap text-right text-xs font-medium tabular-nums ${dayTone}`}
                >
                  {dayMove}
                </span>
              </span>
              <span className="sr-only">{priceSaid}</span>
              {staleBadge && <span className="mt-0.5 block">{staleBadge}</span>}
            </>
          ) : (
            <span className="text-text-muted">
              {/* The dash where the prices end, beside the same empty slot. */}
              <span
                aria-hidden="true"
                className="inline-flex items-baseline justify-end gap-1.5"
              >
                —<span className={`inline-block ${DAY_SLOT}`} />
              </span>
              <span className="sr-only">{t("investments.line.noPrice")}</span>
            </span>
          )}
        </div>

        <div
          role="cell"
          className={`justify-self-end whitespace-nowrap text-right [grid-area:value] ${AT_WIDE}`}
        >
          {notYet ? (
            <span className="text-sm text-text-muted">
              <span aria-hidden="true">—</span>
              <span className="sr-only">
                {t("investments.line.notHeldYet")}
              </span>
            </span>
          ) : line.value !== null ? (
            <span
              className={`text-sm tabular-nums ${soldOut ? "text-text-muted" : "font-semibold text-text"}`}
            >
              <Sensitive>{formatMoney(line.value, currency, locale)}</Sensitive>
            </span>
          ) : noRate ? (
            <span className="flex flex-col items-end text-sm text-text-muted">
              {t("investments.line.notCounted")}
              <span className="text-xs">
                {t("investments.line.noRate", {
                  currency: price!.currency,
                })}
              </span>
            </span>
          ) : (
            <span className="text-sm text-text-muted">
              <span aria-hidden="true">—</span>
              <span className="sr-only">
                {t("investments.line.notCounted")}
              </span>
            </span>
          )}
        </div>

        {/* The buttons' cell, its phone line included: a near miss opens nothing. */}
        <div
          role="cell"
          data-row-control=""
          className={`cursor-auto [grid-area:actions] ${AT_WIDE}`}
        >
          {actions && (
            <div className={ACTIONS}>
              {line.can_buy_more ? (
                <Button
                  variant="buy"
                  size="sm"
                  className="w-full"
                  aria-label={t("investments.line.buyNamed", named)}
                  onClick={() => onBuy(line)}
                >
                  {t("investments.line.buy")}
                </Button>
              ) : (
                <span />
              )}
              {canSell ? (
                <Button
                  variant="sell"
                  size="sm"
                  className="w-full"
                  aria-label={t("investments.line.sellNamed", named)}
                  onClick={() => onSell(line)}
                >
                  {t("investments.line.sell")}
                </Button>
              ) : (
                <span />
              )}
              {menu.length > 0 ? (
                <RowMenu
                  label={t("investments.line.more", named)}
                  items={menu}
                  tabbable
                  open={menuOpen}
                  onOpenChange={setMenuOpen}
                />
              ) : (
                <span />
              )}
            </div>
          )}
        </div>
      </div>
      {/* A never-priced line's notice: a row of its own, one cell across the columns, so it
        is never announced as another column. It reads as part of the line above. */}
      {price === null && !soldOut && (
        <div
          role="row"
          className={`cursor-pointer px-4 pb-2.5 sm:px-5 ${SUBGRID}`}
          {...rowOpen}
        >
          <div
            role="cell"
            aria-colspan={COLUMNS}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-text [@container(min-width:52rem)]:col-span-full"
          >
            <span className="flex items-start gap-1.5">
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-warning"
              />
              {unknownAsset ? (
                <span>
                  {t("investments.line.noPriceSource", {
                    symbol: instrument.symbol,
                  })}
                </span>
              ) : (
                <NextTry line={line} now={now} vocab={vocab} locale={locale} />
              )}
            </span>
            {byHand && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onRelist(line)}
              >
                {t("investments.line.relist")}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** "No price yet. Next try at 12:10.", with the server's time. */
export function NextTry({
  line,
  now,
  vocab,
  locale,
}: {
  line: Line;
  now: Date;
  vocab: string;
  locale: string;
}) {
  const { t } = useTranslation();
  const { instrument } = line;
  if (!line.next_price_at) {
    // Never worked out here: the schedule is the server's.
    return (
      <span>
        {t(
          instrument.kind === "crypto"
            ? "investments.line.noPriceHour"
            : "investments.line.noPriceMarket",
        )}
      </span>
    );
  }
  const next = when(line.next_price_at, now, vocab, locale);
  return (
    <span>
      {t("investments.line.noPriceAt", {
        time: next.kind === "today" ? next.time : `${next.date}, ${next.time}`,
      })}
    </span>
  );
}

/** The accounts a line is held in: one by name; several, each with its units. Kraken's are
 *  marked as synced from it, which is why such a line offers no Buy or Sell. */
function Accounts({
  line,
  isArchived,
  isExchange,
}: {
  line: Line;
  isArchived: (accountId: string) => boolean;
  isExchange: (accountId: string) => boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const label = (a: Line["accounts"][number]) => {
    const name =
      !a.by_hand && isArchived(a.account_id)
        ? t("investments.line.archived", { name: a.display_name })
        : a.display_name;
    if (!isExchange(a.account_id)) return name;
    const synced = t("investments.line.syncedFrom");
    return (
      <span key={`k-${a.account_id}`} className="whitespace-nowrap">
        <Link2
          aria-hidden="true"
          className="mr-0.5 inline h-3 w-3 align-[-0.125em]"
        />
        <span title={synced}>{name}</span>
        <span className="sr-only"> ({synced})</span>
      </span>
    );
  };
  const parts: ReactNode[] =
    line.accounts.length === 1
      ? [label(line.accounts[0]!)]
      : line.accounts.flatMap((a, i) => [
          i > 0 ? " · " : "",
          label(a),
          " ",
          <Sensitive key={a.account_id}>
            {lineUnits(a.units, line.instrument.kind, locale)}
          </Sensitive>,
        ]);
  return <span>{parts}</span>;
}
