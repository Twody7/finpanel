import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Tailwind's `3xl`: from here the split and Recent activity sit in a rail beside the left. */
export const RAIL_BESIDE = "(min-width: 1800px)";

/**
 * How many rows of a list fit in `space` px once its card's own header, padding and footer
 * (`chrome`) are taken: whole rows only, at least `min` (the rail may then be the taller
 * column) and at most `max` (what was fetched). With nothing measured yet, `min`. A rounding
 * hair (half a pixel) short still counts as fitting.
 */
export function rowsThatFit({
  space,
  chrome,
  row,
  min,
  max,
}: {
  space: number | undefined;
  chrome: number;
  row: number;
  min: number;
  max: number;
}) {
  const fit =
    space === undefined || !(row > 0)
      ? min
      : Math.floor((space - chrome + 0.5) / row);
  return Math.min(max, Math.max(min, fit));
}

/**
 * The px the rail's last card may take so the rail ends level with the left column: the left
 * column's height (its first item's top to its last item's bottom) less what sits above that
 * card in the rail (the split, when `split`, and the gap after it). Undefined below 3xl, where
 * nothing sits beside.
 *
 * No layout loop: the left items are `self-start` (never stretched by a taller rail) and the
 * split's height is its own, so neither depends on the card this sizes. Differences of two
 * tops or bottoms in one column, never positions alone: the rail is sticky.
 */
export function useRailSpace(split: boolean) {
  const [first, setFirst] = useState<HTMLElement | null>(null);
  const [last, setLast] = useState<HTMLElement | null>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [space, setSpace] = useState<number>();
  const current = useRef<number>();
  const update = useCallback((next: number | undefined) => {
    if (next === current.current) return;
    current.current = next;
    setSpace(next);
  }, []);

  useLayoutEffect(() => {
    if (!first || !last || !rail) return update(undefined);
    let beside: MediaQueryList | undefined;
    try {
      beside = window.matchMedia(RAIL_BESIDE);
    } catch {
      beside = undefined;
    }
    const measure = () => {
      if (!beside?.matches) return update(undefined);
      const left =
        last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
      update(Math.floor(left - aboveCard(rail, split)));
    };
    measure();
    beside?.addEventListener("change", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    for (const el of [first, last, rail]) observer?.observe(el);
    return () => {
      beside?.removeEventListener("change", measure);
      observer?.disconnect();
    };
  }, [first, last, rail, split, update]);

  return { first: setFirst, last: setLast, rail: setRail, space };
}

/**
 * What sits above the rail's last card: its first card (the split, when shown) and the gap
 * after it. The first child, never "all but the last": a dialog the card opens renders after
 * it.
 */
function aboveCard(rail: HTMLElement, split: boolean) {
  const above = split ? rail.firstElementChild : null;
  if (!above) return 0;
  const gap = parseFloat(getComputedStyle(rail).rowGap) || 0;
  return above.getBoundingClientRect().height + gap;
}
