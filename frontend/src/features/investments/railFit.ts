import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Tailwind's `3xl`: from here Recent activity sits beside the holdings. */
export const RAIL_BESIDE = "(min-width: 1800px)";

/** What a list may run past its space by and still fit: a rounding hair. */
export const HAIR = 0.5;

/**
 * How many rows of a list fit in `space` px once its card's own header, padding and footer
 * (`chrome`) are taken: whole rows only, at least `min` (the rail may then be the taller
 * column) and at most `max` (what was fetched). With nothing measured yet, `min`. A row short
 * of the space by a rounding hair still counts as fitting.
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
      : Math.floor((space - chrome + HAIR) / row);
  return Math.min(max, Math.max(min, fit));
}

/**
 * The px Recent activity may take: beside the holdings (3xl), their height, so it ends level
 * with them; stacked under them (below 3xl), undefined (the card's minimum).
 */
export function railSpace({
  beside,
  holdings,
}: {
  beside: boolean;
  holdings: number;
}) {
  return beside ? Math.floor(holdings) : undefined;
}

/**
 * `railSpace`, measured. `holdings` is the holdings card's wrapper, which starts on the same
 * row as Recent activity at 3xl. Kept current by a ResizeObserver and the 3xl media query.
 *
 * No layout loop: the holdings are `self-start`, never stretched by a taller Recent activity,
 * so nothing measured depends on the card this sizes.
 */
export function useRailSpace() {
  const [holdings, setHoldings] = useState<HTMLElement | null>(null);
  const [space, setSpace] = useState<number>();
  const current = useRef<number>();
  const update = useCallback((next: number | undefined) => {
    if (next === current.current) return;
    current.current = next;
    setSpace(next);
  }, []);

  useLayoutEffect(() => {
    if (!holdings) return update(undefined);
    let beside: MediaQueryList | undefined;
    try {
      beside = window.matchMedia(RAIL_BESIDE);
    } catch {
      beside = undefined;
    }
    const measure = () =>
      update(
        railSpace({
          beside: !!beside?.matches,
          holdings: holdings.getBoundingClientRect().height,
        }),
      );
    measure();
    beside?.addEventListener("change", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(holdings);
    return () => {
      beside?.removeEventListener("change", measure);
      observer?.disconnect();
    };
  }, [holdings, update]);

  return { holdings: setHoldings, space };
}
