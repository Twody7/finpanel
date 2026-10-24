import { useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertCircle, Plus } from "lucide-react";
import { RowMenu } from "@/features/expenses/transactions/RowMenu";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Group, Line } from "./api";
import { compareUnits } from "./entryForm";
import type { MenuAction } from "./HoldingDialog";
import {
  age,
  closeAge,
  formatPrice,
  lineUnits,
  listingLabel,
  shortDay,
  weekDay,
  when,
} from "./units";

/**
 * The table's grid from 52rem of its own width (container query on the Holdings table):
 * Holding, Units, Price, Value, Paid vs worth, Actions. Every row group and row is a subgrid
 * of it, so the columns line up across the kinds.
 */
export const WIDE_GRID =
  "[@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-[minmax(16rem,1fr)_repeat(4,auto)_auto] [@container(min-width:52rem)]:gap-x-6";
export const SUBGRID =
  "[@container(min-width:52rem)]:col-span-full [@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-subgrid [@container(min-width:52rem)]:gap-x-6";

// Below 52rem a line stacks: the holding (name, then "GIX · Xetra · 12 × €100.00", then its
// accounts) on the left, the value and Paid vs worth on the right. The buttons take a line of
// their own on a phone; from 36rem they sit on the right, beside the accounts. From 52rem it
// takes the table's columns. Cells align to the top, so whatever grows grows downward. No
// row gap: a cell that is there sets its own space, so an empty one (an archived line has no
// buttons) leaves none.
const ROW = `grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 border-t border-border px-4 py-2.5 transition-colors hover:bg-surface-subtle/40 [grid-template-areas:'id_value'_'id_pvw'_'actions_actions'] [@container(min-width:36rem)]:[grid-template-areas:'id_value'_'id_pvw'_'id_actions'] sm:px-5 ${SUBGRID} [@container(min-width:52rem)]:[grid-template-areas:none]`;
/** Space above a stacked cell, none once the line takes the table's columns. */
const STACK_GAP = "mt-1 [@container(min-width:52rem)]:mt-0";

/** A column cell on the table's grid; `area` is its place in the stacked layout. */
const AT_WIDE = "[@container(min-width:52rem)]:[grid-area:auto]";
/** The Units and Price cells: for screen readers only while stacked (the holding's second
 *  line shows them), a column from 52rem. Same cells, same order, at every width. */
const WIDE_ONLY =
  "sr-only [@container(min-width:52rem)]:not-sr-only [@container(min-width:52rem)]:text-right";

export type LineHandlers = {
  onBuyMore: (line: Line) => void;
  onMenu: (line: Line, action: MenuAction) => void;
  onRelist: (line: Line) => void;
  /** Whether an account the line is held in is archived (known once accounts load). */
  isArchived: (accountId: string) => boolean;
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
          aria-colspan={6}
          className={`flex items-baseline justify-between gap-4 ${SUBGRID}`}
        >
          <h3>{t(`investments.kinds.${group.kind}`)}</h3>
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

function HoldingLine({
  line,
  currency,
  onBuyMore,
  onMenu,
  onRelist,
  isArchived,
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
  const listing = listingLabel(instrument);
  const units = (
    <Sensitive>{lineUnits(line.units, instrument.kind, locale)}</Sensitive>
  );
  // A unit count like any other: blurred under "Hide amounts".
  const upcoming = line.upcoming ? (
    <Trans
      i18nKey="investments.line.upcoming"
      values={{
        units: lineUnits(
          line.upcoming.units,
          instrument.kind,
          locale,
          "exceptZero",
        ),
        day: shortDay(line.upcoming.day, vocab),
      }}
      components={{ units: <Sensitive>{null}</Sensitive> }}
    />
  ) : null;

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

  // Only units still to come: nothing is held yet, so there is no value to show. Units at
  // their own scale: 0.00005 of a coin is something.
  const notYet = compareUnits(line.units, "0") === 0 && !!line.upcoming;
  const byHand = line.accounts.some((a) => a.by_hand);
  const named = { name, symbol: instrument.symbol };
  // History reads the entries, so it is there whenever any were recorded by hand: in an open
  // account, a sold-out line, or an archived account (read-only there). Sold and Edit units
  // need units held in an open account.
  const readable =
    byHand || soldOut || line.accounts.some((a) => isArchived(a.account_id));
  const actionsOffered = (
    byHand && !soldOut
      ? ([
          ["sold", "investments.line.sold"],
          ["edit", "investments.line.editUnits"],
          ["history", "investments.line.history"],
        ] as const)
      : readable
        ? ([["history", "investments.line.history"]] as const)
        : []
  ) as readonly (readonly [MenuAction, string])[];
  const menu = actionsOffered.map(([action, key]) => ({
    label: t(key),
    onSelect: () => onMenu(line, action),
  }));
  // Priced, but not in the base currency: no rate to count it with.
  const noRate = line.value === null && price !== null && !soldOut;

  const actions = line.can_buy_more || menu.length > 0;

  return (
    <>
      <div role="row" className={ROW}>
        {/* The holding: its name, then (stacked only, shown to the eye) units × price, then the
          accounts it is held in. */}
        <div
          role="cell"
          className={`flex min-w-0 flex-col gap-0.5 [grid-area:id] ${AT_WIDE}`}
        >
          <div className="flex min-w-0 items-baseline gap-2">
            <span
              title={name}
              className={`min-w-0 truncate text-sm font-medium ${muted}`}
            >
              {name}
            </span>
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
            <span className="sr-only shrink-0 whitespace-nowrap text-xs text-text-muted [@container(min-width:52rem)]:not-sr-only">
              {listing}
            </span>
          </div>
          <div
            aria-hidden="true"
            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-muted [@container(min-width:52rem)]:hidden"
          >
            <span className="tabular-nums">
              {listing} · {units}
              {priceText ? (
                <> × {priceText}</>
              ) : (
                <> · {t("investments.line.noPrice")}</>
              )}
              {upcoming && <> · {upcoming}</>}
            </span>
            {staleBadge}
          </div>
          <Accounts line={line} isArchived={isArchived} />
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
              <span title={priceFrom} className="whitespace-nowrap">
                {priceText}
              </span>
              <span className="sr-only">{priceFrom}</span>
              {staleBadge && <span className="mt-0.5 block">{staleBadge}</span>}
            </>
          ) : (
            <span className="text-text-muted">
              {t("investments.line.noPrice")}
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
          ) : (
            <span className="flex flex-col items-end text-sm text-text-muted">
              {t("investments.line.notCounted")}
              {noRate && (
                <span className="text-xs">
                  {t("investments.line.noRate", { currency: price.currency })}
                </span>
              )}
            </span>
          )}
        </div>

        <div
          role="cell"
          className={`flex flex-col items-end text-right [grid-area:pvw] ${STACK_GAP} ${AT_WIDE}`}
        >
          {line.paid_vs_worth ? (
            <>
              <span
                className={`whitespace-nowrap text-sm tabular-nums ${
                  sign(line.paid_vs_worth.amount) > 0
                    ? "text-success"
                    : "text-text"
                }`}
              >
                <Sensitive>
                  {formatMoney(line.paid_vs_worth.amount, currency, locale, {
                    signDisplay: "exceptZero",
                  })}
                </Sensitive>
              </span>
              {line.paid_vs_worth.partial && (
                <span className="text-xs text-text-muted">
                  {t("investments.line.partial")}
                </span>
              )}
            </>
          ) : (
            <span className="text-sm text-text-muted">
              <span aria-hidden="true">—</span>
              <span className="sr-only">
                {t("investments.line.paidUnknown")}
              </span>
            </span>
          )}
        </div>

        {/* Bought more, then the menu in the outer slot. The cell keeps both buttons' width
          from 52rem, so a line with fewer actions keeps the column steady. */}
        <div
          role="cell"
          className={`flex items-center justify-end gap-2 [grid-area:actions] ${actions ? STACK_GAP : ""} ${AT_WIDE} [@container(min-width:52rem)]:min-w-[11.5rem]`}
        >
          {line.can_buy_more && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus aria-hidden="true" className="h-4 w-4" />}
              aria-label={t("investments.line.boughtMoreNamed", named)}
              onClick={() => onBuyMore(line)}
            >
              {t("investments.line.boughtMore")}
            </Button>
          )}
          {menu.length > 0 && (
            <RowMenu
              label={t("investments.line.more", named)}
              items={menu}
              tabbable
              open={menuOpen}
              onOpenChange={setMenuOpen}
            />
          )}
        </div>
      </div>
      {/* A never-priced line's notice: a row of its own, one cell across the six columns, so
        it is never announced as a seventh column. It reads as part of the line above. */}
      {price === null && !soldOut && (
        <div role="row" className={`px-4 pb-2.5 sm:px-5 ${SUBGRID}`}>
          <div
            role="cell"
            aria-colspan={6}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-text [@container(min-width:52rem)]:col-span-full"
          >
            <span className="flex items-start gap-1.5">
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-warning"
              />
              <NextTry line={line} now={now} vocab={vocab} locale={locale} />
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onRelist(line)}
            >
              {t("investments.line.relist")}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

/** "No price for ABC on Xetra yet. finpanel will try again at 12:10.", with the server's time. */
function NextTry({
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
  const listing =
    instrument.kind === "crypto"
      ? instrument.symbol
      : t("investments.line.listingOn", {
          symbol: instrument.symbol,
          exchange: instrument.exchange_name,
        });
  if (!line.next_price_at) {
    // Never worked out here: the schedule is the server's.
    return (
      <span>
        {t(
          instrument.kind === "crypto"
            ? "investments.line.noPriceHour"
            : "investments.line.noPriceMarket",
          { listing },
        )}
      </span>
    );
  }
  const next = when(line.next_price_at, now, vocab, locale);
  return (
    <span>
      {t("investments.line.noPriceAt", {
        listing,
        time: next.kind === "today" ? next.time : `${next.date}, ${next.time}`,
      })}
    </span>
  );
}

/** The accounts a line is held in: one by name; several, each with its units. */
function Accounts({
  line,
  isArchived,
}: {
  line: Line;
  isArchived: (accountId: string) => boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const label = (a: Line["accounts"][number]) =>
    !a.by_hand && isArchived(a.account_id)
      ? t("investments.line.archived", { name: a.display_name })
      : a.display_name;
  const parts: ReactNode[] =
    line.accounts.length === 1
      ? [label(line.accounts[0]!)]
      : line.accounts.flatMap((a, i) => [
          i > 0 ? " · " : "",
          `${label(a)} `,
          <Sensitive key={a.account_id}>
            {lineUnits(a.units, line.instrument.kind, locale)}
          </Sensitive>,
        ]);
  return <p className="text-xs text-text-muted">{parts}</p>;
}
