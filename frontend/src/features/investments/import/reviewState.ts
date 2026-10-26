import { fromScaled, toScaled } from "@/shared/decimal";
import type { Listing, ListingIn } from "../api";
import { compareUnits } from "../entryForm";
import type {
  Broker,
  ImportCommit,
  ImportLot,
  ImportPosition,
  ImportPreview,
} from "./api";

/**
 * The review's rules, kept apart from the screens: what each line needs before Save, what
 * the footer counts, and the commit the choices make. Units and prices stay decimal strings.
 */

/** What the person decided for a line: its listing (null: not chosen yet), and Skip. */
export type LineChoice = {
  listing: Listing | null;
  /** Listings found through "Another listing", offered beside the candidates. */
  found: Listing[];
  skipped: boolean;
};

export type Choices = Record<string, LineChoice>;
/** A lot's owner by lot key: a child's id, or null for the household. */
export type Owners = Record<string, string | null>;

/** The instrument a listing becomes: the server's own key (`instrument_symbol_uq`). */
export const listingKey = (
  l: Pick<Listing, "kind" | "symbol" | "exchange" | "coingecko_id">,
) => [l.kind, l.symbol, l.exchange, l.coingecko_id ?? ""].join("|");

/** A line's pre-choice is taken only when it is certain (an exact match). */
export function initialChoices(preview: ImportPreview): Choices {
  return Object.fromEntries(
    preview.positions.map((p) => [
      p.key,
      {
        listing:
          p.certain && p.selected !== null
            ? (p.candidates[p.selected] ?? null)
            : null,
        found: [],
        skipped: false,
      },
    ]),
  );
}

/**
 * The preview as the review shows it. What it says about the account (lots already there,
 * units held, the gap) was worked out for each line's pre-chosen listing: on another one it
 * no longer holds, so that line's lots read as new (each with its For) and its held units and
 * gap are left to Save, which works them out again. A new account holds nothing, whatever
 * the listing.
 */
export function settled(
  preview: ImportPreview,
  choices: Choices,
  newAccount: boolean,
): ImportPreview {
  if (newAccount) return preview;
  const moved = new Set(
    preview.positions
      .filter((p) => {
        const listing = choices[p.key]?.listing;
        if (!listing) return false;
        const pre = p.selected !== null ? p.candidates[p.selected] : undefined;
        return !pre || listingKey(pre) !== listingKey(listing);
      })
      .map((p) => p.key),
  );
  if (moved.size === 0) return preview;
  return {
    ...preview,
    positions: preview.positions.map((p) =>
      moved.has(p.key) ? { ...p, already_units: "0" } : p,
    ),
    lots: preview.lots.map((l) =>
      moved.has(l.position_key) && l.already ? { ...l, already: false } : l,
    ),
    reconciliation: preview.reconciliation.filter((r) => !moved.has(r.key)),
  };
}

/** How a line reads before a listing is chosen: the statement's own ticker, else its name. */
export const statementLabel = (p: ImportPosition) => p.symbol ?? p.name;

/**
 * The order the review lists the lines in, worked out once: those needing a choice first,
 * then A–Z by ticker. Never again after a choice, so nothing moves under the pointer.
 */
export function reviewOrder(
  preview: ImportPreview,
  choices: Choices,
  language: string,
): ImportPosition[] {
  const collator = new Intl.Collator(language, { sensitivity: "base" });
  return [...preview.positions].sort(
    (a, b) =>
      Number(choices[a.key]?.listing != null) -
        Number(choices[b.key]?.listing != null) ||
      collator.compare(statementLabel(a), statementLabel(b)),
  );
}

/**
 * Lines that share a listing with another included line (Ruling 79), each with the other's
 * label: "Same listing as GAMC.US".
 */
export function duplicates(
  positions: ImportPosition[],
  choices: Choices,
): Record<string, string> {
  const byKey = new Map<string, ImportPosition[]>();
  for (const p of positions) {
    const c = choices[p.key];
    if (!c || c.skipped || !c.listing) continue;
    const k = listingKey(c.listing);
    byKey.set(k, [...(byKey.get(k) ?? []), p]);
  }
  const out: Record<string, string> = {};
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    for (const p of group) {
      const other = group.find((q) => q.key !== p.key)!;
      out[p.key] = statementLabel(other);
    }
  }
  return out;
}

/** Lines Save can't take yet: no listing, or one another line has. In the review's order. */
export function unresolved(
  ordered: ImportPosition[],
  choices: Choices,
): string[] {
  const same = duplicates(ordered, choices);
  return ordered
    .filter((p) => {
      const c = choices[p.key];
      return !!c && !c.skipped && (!c.listing || p.key in same);
    })
    .map((p) => p.key);
}

/** A line's lots, the new ones and those the account already has. */
export const lotsOf = (preview: ImportPreview, key: string) =>
  preview.lots.filter((l) => l.position_key === key);

/** What the footer counts: lines and new lots included, lines skipped, lots already in. */
export function counts(preview: ImportPreview, choices: Choices) {
  const included = preview.positions.filter((p) => !choices[p.key]?.skipped);
  const keys = new Set(included.map((p) => p.key));
  const lots = preview.lots.filter((l) => keys.has(l.position_key));
  const gaps = preview.reconciliation.filter(
    (r) => keys.has(r.key) && compareUnits(r.gap, "0") !== 0,
  );
  return {
    holdings: included.length,
    lots: lots.filter((l) => !l.already).length,
    already: lots.filter((l) => l.already).length,
    skipped: preview.positions.length - included.length,
    gaps: gaps.length,
  };
}

/** The Set cash switch's default (Ruling 74): on, unless every lot is already imported. */
export const cashByDefault = (preview: ImportPreview) =>
  preview.cash !== null &&
  !(preview.lots.length > 0 && preview.lots.every((l) => l.already));

/** The listing a commit sends back: the search's shape without its display-only name. */
export function listingIn(l: Listing): ListingIn {
  return {
    kind: l.kind,
    name: l.name,
    symbol: l.symbol,
    exchange: l.exchange,
    currency: l.currency,
    isin: l.isin,
    yahoo_symbol: l.yahoo_symbol,
    av_symbol: l.av_symbol,
    coingecko_id: l.coingecko_id,
  };
}

/** Where the lots go: an account already there, or one the commit creates. */
export type Target =
  | { accountId: string }
  | { newAccount: { display_name: string; currency: string } };

/**
 * The commit the choices make: every included line on its listing, all its lots (those
 * already imported are skipped by the server and counted), each with its owner, and the
 * statement's cash when Set cash is on.
 */
export function commitBody(
  preview: ImportPreview,
  choices: Choices,
  owners: Owners,
  target: Target,
  setCash: boolean,
): ImportCommit {
  const included = preview.positions.filter((p) => {
    const c = choices[p.key];
    return !!c && !c.skipped && !!c.listing;
  });
  const keys = new Set(included.map((p) => p.key));
  return {
    broker: preview.broker,
    ...("accountId" in target
      ? { account_id: target.accountId }
      : { new_account: target.newAccount }),
    cash:
      setCash && preview.cash !== null
        ? { amount: preview.cash, currency: preview.account_currency }
        : null,
    start_day: preview.start_day,
    end_day: preview.end_day,
    positions: included.map((p) => ({
      key: p.key,
      listing: listingIn(choices[p.key]!.listing!),
      units: p.units,
    })),
    lots: preview.lots
      .filter((l) => keys.has(l.position_key))
      .map((l) => ({
        position_key: l.position_key,
        external_id: l.external_id,
        day: l.day,
        type: l.type,
        units: l.units,
        price: l.price,
        currency: l.currency,
        fees: l.fees,
        fees_currency: l.fees_currency,
        owner_child_id: l.already ? null : (owners[l.key] ?? null),
      })),
  };
}

const PRICE_SCALE = 12;

/**
 * A lot's price and fees as the commit will store them, for showing: in the lot's currency,
 * else the chosen listing's. XTB writes a London line's prices in pence: on a listing quoted
 * in pounds they are a hundredth (Ruling 86, decided as the commit decides it).
 */
export function lotMoney(
  broker: Broker,
  position: ImportPosition,
  lot: ImportLot,
  listing: Listing | null,
): {
  price: { amount: string; currency: string | null } | null;
  fees: { amount: string; currency: string | null } | null;
} {
  const pence =
    broker === "xtb" &&
    position.key.toUpperCase().endsWith(".UK") &&
    listing?.currency === "GBP";
  const shown = (amount: string, currency: string | null) => ({
    amount: pence
      ? fromScaled(toScaled(amount, PRICE_SCALE) / 100n, PRICE_SCALE)
      : amount,
    currency: currency ?? listing?.currency ?? null,
  });
  // Fees go with a price, as the commit stores them.
  return {
    price: lot.price === null ? null : shown(lot.price, lot.currency),
    fees:
      lot.fees === null || lot.price === null
        ? null
        : shown(lot.fees, lot.fees_currency),
  };
}
