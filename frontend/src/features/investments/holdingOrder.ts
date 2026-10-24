import { useState } from "react";
import { compare } from "@/shared/decimal";
import type { Line } from "./api";
import { compareUnits } from "./entryForm";

export type OrderKey = "name" | "units" | "price" | "value";
export type OrderDir = "asc" | "desc";
/** How the lines of every kind group are ordered (Ruling 47): one order for all the groups. */
export type HoldingOrder = { key: OrderKey; dir: OrderDir };
/** An order as the select and storage say it: "value-desc". */
export type OrderValue = `${OrderKey}-${OrderDir}`;

export const DEFAULT_ORDER: HoldingOrder = { key: "value", dir: "desc" };

/** The select's eight options, in its order (UX review feedback-2 §8.4). */
export const ORDER_OPTIONS: OrderValue[] = [
  "value-desc",
  "value-asc",
  "name-asc",
  "name-desc",
  "units-desc",
  "units-asc",
  "price-desc",
  "price-asc",
];

/** A header's first click: names A to Z, figures largest first. */
export const firstDirection = (key: OrderKey): OrderDir =>
  key === "name" ? "asc" : "desc";

export const orderValue = (order: HoldingOrder): OrderValue =>
  `${order.key}-${order.dir}`;

export function parseOrder(value: string | null): HoldingOrder {
  if (!value || !(ORDER_OPTIONS as string[]).includes(value))
    return DEFAULT_ORDER;
  const [key, dir] = value.split("-") as [OrderKey, OrderDir];
  return { key, dir };
}

/** Per browser, so the order survives a reload. */
export const ORDER_KEY = "finpanel.investments.order";

export function useHoldingOrder() {
  const [order, setOrder] = useState<HoldingOrder>(() => {
    try {
      return parseOrder(localStorage.getItem(ORDER_KEY));
    } catch {
      return DEFAULT_ORDER;
    }
  });
  const choose = (next: HoldingOrder) => {
    setOrder(next);
    try {
      localStorage.setItem(ORDER_KEY, orderValue(next));
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  };
  return [order, choose] as const;
}

/**
 * Where a line goes whatever the order: 0 ranked; 1 never priced, no rate or only units still
 * to come; 2 sold out.
 */
function tail(line: Line): 0 | 1 | 2 {
  if (line.sold_out) return 2;
  if (line.value === null) return 1;
  if (compareUnits(line.units, "0") === 0 && line.upcoming) return 1;
  return 0;
}

/**
 * The lines of one group in `order`. Ranked lines first; then, whatever the direction, the
 * lines with no value (never priced, no rate, not held yet) and then the sold-out ones, each by
 * name. Price compares the price in the household's currency: a $180 stock is not dearer than
 * a €170 one by its own figure. Ties go by name A to Z, then id.
 */
export function orderLines(
  lines: Line[],
  order: HoldingOrder,
  lang: string,
): Line[] {
  const byName = (a: Line, b: Line) =>
    a.instrument.name.localeCompare(b.instrument.name, lang, {
      sensitivity: "base",
      numeric: true,
    });
  const tie = (a: Line, b: Line) =>
    byName(a, b) ||
    (a.instrument.id < b.instrument.id
      ? -1
      : a.instrument.id > b.instrument.id
        ? 1
        : 0);
  const ranked = (a: Line, b: Line): number => {
    switch (order.key) {
      case "name":
        return byName(a, b);
      case "units":
        return compareUnits(a.units, b.units);
      case "price":
        return compare(
          a.price?.base_amount ?? "0",
          b.price?.base_amount ?? "0",
        );
      case "value":
        return compare(a.value ?? "0", b.value ?? "0");
    }
  };
  const flip = order.dir === "desc" ? -1 : 1;
  return [...lines].sort((a, b) => {
    const ta = tail(a);
    const tb = tail(b);
    if (ta !== tb) return ta - tb;
    if (ta !== 0) return tie(a, b);
    return ranked(a, b) * flip || tie(a, b);
  });
}
