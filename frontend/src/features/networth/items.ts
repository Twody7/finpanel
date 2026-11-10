import { useState } from "react";
import {
  FEE_DECIMALS,
  parseNumber,
  utcToday,
  valueOf,
} from "@/features/investments/entryForm";
import type { Item, ItemKind, LeftOut } from "./api";

export type Side = Item["side"];

/** Each side's kinds in the order the forms offer them and the list groups them. */
export const KINDS: Record<Side, ItemKind[]> = {
  owned: ["property", "vehicle", "other_asset"],
  owed: ["mortgage", "loan", "other_debt"],
};

export const SIDES: Side[] = ["owned", "owed"];

/**
 * One side's items, by kind (in the forms' order) then name. Never by value, so a line stays
 * where it was when its value changes.
 */
export function sideItems(items: Item[], side: Side, vocab: string) {
  const order = KINDS[side];
  return items
    .filter((i) => i.side === side)
    .sort(
      (a, b) =>
        order.indexOf(a.kind) - order.indexOf(b.kind) ||
        a.name.localeCompare(b.name, vocab, { sensitivity: "base" }),
    );
}

/** Whether the figures left the item out for want of an exchange rate. */
export const isLeftOut = (item: Item, leftOut: LeftOut[]) =>
  leftOut.some((l) => l.name === item.name && l.currency === item.currency);

const utcDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
};

/** "10 Nov 2026", for a calendar day ("YYYY-MM-DD"), in UTC so it never slips a day. */
export const fullDay = (day: string, vocab: string) =>
  new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(utcDate(day));

/** "10 Nov" in the current year, "10 Nov 2024" before it. */
export const updatedDay = (day: string, vocab: string, today: string) =>
  day.slice(0, 4) === today.slice(0, 4)
    ? new Intl.DateTimeFormat(vocab, {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }).format(utcDate(day))
    : fullDay(day, vocab);

/** finpanel's days run on UTC, as the server's do. */
export const today = () => utcToday(new Date());

/**
 * A typed value or amount owed, as the decimal string the API takes, or null when it isn't
 * one amount of 0 or more: the household's decimal mark, at most four decimals (money's
 * scale), no sign. The investments forms' reading, so "1,234" is a thousand where it would be.
 */
export const parseValue = (text: string, locale: string) =>
  valueOf(parseNumber(text, locale, FEE_DECIMALS));

/** A day the form may take: a real date, today at the latest. */
export const validDay = (day: string, max: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= max;

/**
 * The highlight a changed figure runs once: a new key each time `value` changes after the
 * first render, so the element remounts and the animation plays again.
 */
export function useFlash(value: string) {
  const [seen, setSeen] = useState(value);
  const [count, setCount] = useState(0);
  if (value !== seen) {
    setSeen(value);
    setCount(count + 1);
  }
  return {
    key: count,
    className: count > 0 ? "motion-safe:animate-value-flash" : "",
  };
}
