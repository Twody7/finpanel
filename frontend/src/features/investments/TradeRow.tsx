import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import type { RecentEntry } from "./api";
import { InstrumentLogo } from "./InstrumentLogo";
import { shortDay } from "./units";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney, formatUnits } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";

// One row, two shapes (UX review children-row §2.2), by the width of the list's container:
// from 24rem one line (date, Buy/Sell, ticker, units, amount); under it two lines, the ticker
// and amount first and the date, tag and units under the ticker. The DOM keeps the reading
// order either way. Literal strings, so Tailwind finds every class.
export const TRADE_ROW =
  "grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 [@container(min-width:24rem)]:grid-cols-[4.5rem_3rem_minmax(0,1fr)_auto_minmax(5.5rem,auto)] [@container(min-width:24rem)]:gap-x-3";
const DATE =
  "col-start-1 row-start-2 whitespace-nowrap pl-7 text-xs tabular-nums text-text-muted [@container(min-width:24rem)]:row-start-1 [@container(min-width:24rem)]:pl-0";
const TAG = "col-start-2 row-start-2 [@container(min-width:24rem)]:row-start-1";
const NAME =
  "col-span-3 col-start-1 row-start-1 flex min-w-0 items-center gap-2 [@container(min-width:24rem)]:col-span-1 [@container(min-width:24rem)]:col-start-3";
const UNITS =
  "col-start-3 row-start-2 whitespace-nowrap text-xs tabular-nums text-text-muted [@container(min-width:24rem)]:col-start-4 [@container(min-width:24rem)]:row-start-1 [@container(min-width:24rem)]:text-right [@container(min-width:24rem)]:text-sm";
const AMOUNT =
  "col-start-4 row-start-1 whitespace-nowrap text-right text-sm font-semibold tabular-nums [@container(min-width:24rem)]:col-start-5";

/** Beside the holding's name, the ticker keeps its width: the name gives way first. */
const SYMBOL_NAMED = "[@container(min-width:40rem)]:shrink-0";
const HOLDING_NAME =
  "hidden min-w-0 truncate text-sm text-text-muted [@container(min-width:40rem)]:block";

/** The Buy and Sell buttons' outline, on the surface (the owner's override, Ruling 44). */
const PILL = {
  buy: "border-success/60 text-success",
  sell: "border-danger/50 text-danger",
} as const;

/** "23 Oct", or "23 Oct 25" for another year: in UTC, the year too, so it never slips a day. */
export function dayLabel(day: string, vocab: string, now: Date) {
  if (Number(day.slice(0, 4)) === now.getUTCFullYear())
    return shortDay(day, vocab);
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/**
 * A buy or a sale as a log line: when, Buy or Sell, the ticker by its logo, the units moved
 * (unsigned: the tag says which way) and the cash that moved, signed, green only for money
 * in. With no cash recorded, a dash: an amount is never made up from price x units. Not
 * clickable; with `onOpen`, the ticker opens that holding's own History. With `named`, the
 * holding's name follows the ticker, muted and truncated, once the list is 40rem wide (the
 * household's rail: same row, more information).
 */
export function TradeRow({
  entry,
  onOpen,
  named = false,
}: {
  entry: RecentEntry;
  onOpen?: (opener: HTMLButtonElement) => void;
  named?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const { instrument } = entry;
  const kind = entry.type === "sell" ? "sell" : "buy";
  const cash = entry.cash_amount;
  const noAmount = t(
    entry.price ? "investments.recent.noCash" : "investments.recent.noPrice",
  );
  const name = (
    <>
      <InstrumentLogo instrument={instrument} size="xs" />
      <span
        title={instrument.name}
        className={`min-w-0 truncate text-sm font-medium text-text ${named ? SYMBOL_NAMED : ""}`}
      >
        {instrument.symbol}
      </span>
    </>
  );
  const holdingName = named && (
    <span title={instrument.name} className={HOLDING_NAME}>
      {instrument.name}
    </span>
  );
  return (
    <li className={TRADE_ROW}>
      <span className={DATE}>{dayLabel(entry.day, vocab, new Date())}</span>
      <span className={TAG}>
        <span
          className={`inline-flex rounded-full border bg-surface px-1.5 text-xs font-medium [@container(min-width:24rem)]:px-2 [@container(min-width:24rem)]:py-0.5 ${PILL[kind]}`}
        >
          {t(`investments.recent.${kind}`)}
        </span>
      </span>
      {onOpen ? (
        <span className={NAME}>
          {/* A bordered chip, as anything that acts looks like a button. */}
          <button
            type="button"
            onClick={(e) => onOpen(e.currentTarget)}
            className="-my-0.5 -ml-1 inline-flex min-w-0 items-center gap-2 rounded-md border border-border bg-surface py-0.5 pl-1 pr-2 transition-colors hover:bg-surface-subtle"
          >
            {name}
          </button>
          {holdingName}
        </span>
      ) : (
        <span className={NAME}>
          {name}
          {holdingName}
        </span>
      )}
      <span className={UNITS}>
        <Sensitive>
          {formatUnits(entry.units.replace(/^-/, ""), locale)}
        </Sensitive>
      </span>
      <span className={AMOUNT}>
        {cash && entry.cash_currency ? (
          <span className={sign(cash) > 0 ? "text-success" : "text-text"}>
            <Sensitive>
              {formatMoney(cash, entry.cash_currency, locale, {
                signDisplay: "exceptZero",
              })}
            </Sensitive>
          </span>
        ) : (
          <span title={noAmount} className="font-normal text-text-muted">
            <span aria-hidden="true">–</span>
            <span className="sr-only">{noAmount}</span>
          </span>
        )}
      </span>
    </li>
  );
}
