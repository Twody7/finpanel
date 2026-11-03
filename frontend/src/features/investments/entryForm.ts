import { fromScaled, toScaled } from "@/shared/decimal";
import { decimalMark } from "@/shared/format";

export { decimalMark };

/**
 * The rules behind the holding forms (Trade, a row's Buy and Sell, Edit units), kept
 * apart from the components so each can be read and tested on its own. Everything here is
 * exact: units and prices are decimal strings, never floats.
 */

/** Units and unit prices carry ten decimals, as the ledger stores them. */
export const UNIT_DECIMALS = 10;
/** Fees are money: four decimals, as the ledger stores them. */
export const FEE_DECIMALS = 4;

export type Parsed =
  { value: string } | { problem: "empty" | "invalid" | "decimals" };

const TYPED = /^(\d+)(?:([.,])(\d+))?$/;

/**
 * A number typed into a unit, price or fee field, as the decimal string the API takes. A
 * point or a comma is the decimal mark (phone keypads differ), but the household's own
 * thousands separator before exactly three digits ("1,234" in English, "1.234" in
 * Portuguese) is refused rather than read as a fraction: it most likely means a thousand.
 * No sign: what the number means (bought, sold, taken off) is said in words.
 */
export function parseNumber(
  text: string,
  locale: string,
  maxDecimals = UNIT_DECIMALS,
): Parsed {
  const typed = text.trim();
  if (!typed) return { problem: "empty" };
  const m = TYPED.exec(typed);
  if (!m) return { problem: "invalid" };
  const [, digits, mark, fraction = ""] = m;
  const whole = digits!.replace(/^0+(?=\d)/, "");
  if (
    mark &&
    mark !== decimalMark(locale) &&
    /^[1-9]\d{0,2}$/.test(whole) &&
    fraction.length === 3
  )
    return { problem: "invalid" };
  if (fraction.length > maxDecimals) return { problem: "decimals" };
  return { value: fraction ? `${whole}.${fraction}` : whole };
}

/** A decimal string's value, or null: for the parsed value of a field when it parses. */
export const valueOf = (p: Parsed) => ("value" in p ? p.value : null);

const scaled = (s: string) => toScaled(s, UNIT_DECIMALS);
const plain = (u: bigint) => fromScaled(u, UNIT_DECIMALS);

export const addUnits = (a: string, b: string) => plain(scaled(a) + scaled(b));
export const subUnits = (a: string, b: string) => plain(scaled(a) - scaled(b));
export const plainUnits = (a: string) => plain(scaled(a));
export function compareUnits(a: string, b: string): -1 | 0 | 1 {
  const d = scaled(a) - scaled(b);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}

/** Edit units' three ways to say a change. */
export type How = "set" | "add" | "take";

/** What Edit units sends: the signed change, from the typed figure and what is held there. */
export function adjustDelta(how: How, typed: string, held: string) {
  if (how === "set") return subUnits(typed, held);
  return how === "add" ? plainUnits(typed) : subUnits("0", typed);
}

/** The UTC date, the ledger's day: an entry dated after it is upcoming. */
export const utcToday = (now: Date) => now.toISOString().slice(0, 10);
export const isUpcoming = (day: string, now: Date) => day > utcToday(now);
/** When the UTC day after `now` starts, the moment an upcoming entry shows. */
export function nextUtcMidnight(now: Date) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
}

/** A message for a field: an i18n key and its values. */
export type Problem = { key: string; values?: Record<string, string> };
const problem = (name: string, values?: Record<string, string>): Problem =>
  values
    ? { key: `investments.form.errors.${name}`, values }
    : { key: `investments.form.errors.${name}` };

/** What is held where the entry goes, for the sale and Take off checks. */
export type Held = {
  /** The decimal string. */
  units: string;
  /** As the person reads it ("0.9936"). */
  label: string;
  account: string;
  /** On a child's page, the child's name: whose units these are. */
  owner?: string;
};

export type TradeValues = {
  units: string;
  day: string;
  price: string;
  fees: string;
};
export type TradeField = keyof TradeValues;
export type TradeContext = {
  type: "buy" | "sell";
  locale: string;
  /** The local date: a later day is refused. */
  today: string;
  /** A sale's account and what it holds there. */
  held?: Held;
  /** On Save: the cross-field rule (fees need a price) is checked too. */
  submit?: boolean;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function checkUnits(text: string, ctx: TradeContext) {
  const parsed = parseNumber(text, ctx.locale);
  if ("problem" in parsed) {
    if (parsed.problem === "empty")
      return problem(ctx.type === "buy" ? "unitsBuyEmpty" : "unitsSellEmpty");
    return problem(
      parsed.problem === "decimals" ? "unitsDecimals" : "unitsInvalid",
    );
  }
  if (compareUnits(parsed.value, "0") <= 0) return problem("unitsInvalid");
  if (
    ctx.type === "sell" &&
    ctx.held &&
    compareUnits(parsed.value, ctx.held.units) > 0
  )
    return ctx.held.owner
      ? problem("unitsAboveHeldChild", {
          name: ctx.held.owner,
          units: ctx.held.label,
          account: ctx.held.account,
        })
      : problem("unitsAboveHeld", {
          units: ctx.held.label,
          account: ctx.held.account,
        });
  return undefined;
}

/** What the "For <name>" fields add up to: the ones that parse; an empty one is 0. */
export function childrenSum(texts: string[], locale: string) {
  return texts
    .map((text) => valueOf(parseNumber(text, locale)))
    .reduce<string>((sum, v) => (v ? addUnits(sum, v) : sum), "0");
}

/**
 * One "For <name>" field of a household buy (UX review §4.3): empty is 0; otherwise units
 * like Units' own, at most the buy's units on its own, and with the other children's at most
 * the buy's units together. The two size checks wait for Units to be valid.
 */
export function checkChildUnits(
  text: string,
  ctx: {
    locale: string;
    /** The buy's units, when they are valid. */
    units: string | null;
    /** The buy's units as the message says them. */
    label: string;
    /** Every child field's units together, this one included. */
    sum: string;
  },
) {
  if (!text.trim()) return undefined;
  const parsed = parseNumber(text, ctx.locale);
  if ("problem" in parsed)
    return problem(
      parsed.problem === "decimals" ? "unitsDecimals" : "childUnitsInvalid",
    );
  if (!ctx.units) return undefined;
  if (compareUnits(parsed.value, ctx.units) > 0)
    return problem("childUnitsAbove", { units: ctx.label });
  if (compareUnits(ctx.sum, ctx.units) > 0)
    return problem("childrenUnitsAbove", { units: ctx.label });
  return undefined;
}

export function checkDay(day: string, today: string) {
  if (!DAY.test(day)) return problem("dayEmpty");
  return day > today ? problem("dayFuture") : undefined;
}

export function checkPrice(text: string, locale: string) {
  if (!text.trim()) return undefined;
  const parsed = valueOf(parseNumber(text, locale));
  return parsed === null || compareUnits(parsed, "0") <= 0
    ? problem("price")
    : undefined;
}

export function checkFees(text: string, locale: string) {
  if (!text.trim()) return undefined;
  return valueOf(parseNumber(text, locale, FEE_DECIMALS)) === null
    ? problem("fees")
    : undefined;
}

/** One field's message, as checked when it is left. */
export function checkTradeField(
  field: TradeField,
  values: TradeValues,
  ctx: TradeContext,
) {
  switch (field) {
    case "units":
      return checkUnits(values.units, ctx);
    case "day":
      return checkDay(values.day, ctx.today);
    case "price":
      return checkPrice(values.price, ctx.locale);
    case "fees":
      return checkFees(values.fees, ctx.locale);
  }
}

/**
 * Every field's message, in reading order. On Save (`submit`) fees without a price are
 * refused too: flagged on leaving the field, it would nag someone who fills Fees first.
 */
export function validateTrade(
  values: TradeValues,
  ctx: TradeContext,
): Partial<Record<TradeField, Problem>> {
  const out: Partial<Record<TradeField, Problem>> = {};
  for (const field of ["units", "day", "price", "fees"] as const) {
    const p = checkTradeField(field, values, ctx);
    if (p) out[field] = p;
  }
  if (ctx.submit && !out.fees && values.fees.trim() && !values.price.trim())
    out.fees = problem("feesNeedPrice");
  return out;
}

/** Edit units' Units field, in the mode's own words. */
export function checkEditUnits(
  how: How,
  text: string,
  ctx: { locale: string; held: Held },
) {
  const parsed = parseNumber(text, ctx.locale);
  if ("problem" in parsed && parsed.problem === "decimals")
    return problem("unitsDecimals");
  const value = valueOf(parsed);
  if (how === "set") {
    if (value === null) return problem("setInvalid");
    return compareUnits(value, ctx.held.units) === 0
      ? problem("setSame")
      : undefined;
  }
  if (value === null || compareUnits(value, "0") === 0)
    return problem(how === "add" ? "addInvalid" : "takeInvalid");
  if (how === "take" && compareUnits(value, ctx.held.units) > 0)
    return ctx.held.owner
      ? problem("takeAboveHeldChild", {
          name: ctx.held.owner,
          units: ctx.held.label,
          account: ctx.held.account,
        })
      : problem("takeAboveHeld", {
          units: ctx.held.label,
          account: ctx.held.account,
        });
  return undefined;
}

/**
 * One owner's row of Edit units shared with children (children's UX review §2): Set wants a
 * figure for every row (left as it opened, it changes nothing); Add and Take off leave an
 * empty row unchanged, and Take off takes at most what that owner holds there.
 */
export function checkOwnerRow(
  how: How,
  text: string,
  ctx: { locale: string; held: Held },
) {
  const parsed = parseNumber(text, ctx.locale);
  if ("problem" in parsed && parsed.problem === "decimals")
    return problem("unitsDecimals");
  if (how === "set")
    return "value" in parsed ? undefined : problem("ownerSetInvalid");
  if (!text.trim()) return undefined;
  return checkEditUnits(how, text, ctx);
}

/** A row's signed change: "0" when it says none, or says nothing that can be read. */
export function ownerDelta(
  how: How,
  text: string,
  held: string,
  locale: string,
) {
  const typed = valueOf(parseNumber(text, locale));
  return typed === null ? "0" : adjustDelta(how, typed, held);
}
