import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Tailwind's `3xl`: from here the split and Recent activity sit in a rail beside the left. */
export const RAIL_BESIDE = "(min-width: 1800px)";

/** What a list may run past its space by and still fit: a rounding hair. */
export const HAIR = 0.5;

/**
 * Beside the split (the half-and-half row below 3xl), what the last row may run past the
 * split's height by: the See all history line's top padding (12px), which the row then takes.
 * The row's two cards grow by those few px together, so the split keeps no visible blank, and
 * a row isn't held back for 3px (as at 1500–1799px, where the split's halves side by side left
 * 42.5px for a 45.5px row, and See all history sat a row's height below the list).
 */
export const HALVES_GIVE = 12;

/**
 * How many rows of a list fit in `space` px once its card's own header, padding and footer
 * (`chrome`) are taken: whole rows only, at least `min` (the rail may then be the taller
 * column) and at most `max` (what was fetched). With nothing measured yet, `min`. A row short
 * of the space by no more than `give` still counts as fitting (a rounding hair by default).
 */
export function rowsThatFit({
  space,
  chrome,
  row,
  min,
  max,
  give = HAIR,
}: {
  space: number | undefined;
  chrome: number;
  row: number;
  min: number;
  max: number;
  give?: number;
}) {
  const fit =
    space === undefined || !(row > 0)
      ? min
      : Math.floor((space - chrome + give) / row);
  return Math.min(max, Math.max(min, fit));
}

/** Where Recent activity sits: beside the left column (3xl), beside the split, or stacked. */
export type RailLayout = "beside" | "halves" | "stacked";

/**
 * The px Recent activity may take. Beside the left column (3xl): the left column's height less
 * the split and the gap under it, so the rail ends level with the holdings. Beside the split
 * (the half-and-half row below 3xl): the split's own height, so neither card is left with
 * blank space. Stacked (a phone), or no split to sit beside: undefined (the card's minimum).
 */
export function railSpace({
  layout,
  left,
  split,
  gap,
}: {
  layout: RailLayout;
  left: number;
  split: number;
  gap: number;
}) {
  if (layout === "beside") return Math.floor(left - (split ? split + gap : 0));
  if (layout === "halves" && split > 0) return Math.floor(split);
  return undefined;
}

/**
 * `railSpace`, measured. `first` and `last` are the left column's first and last items (from
 * the top of the one to the bottom of the other: a difference within one column, never a
 * position alone, as the rail is sticky); `rail` the row holding the split (its first child,
 * when `split`) and Recent activity. Kept current by a ResizeObserver and the 3xl media query.
 *
 * No layout loop: the left items are `self-start`, never stretched by a taller rail, and the
 * split is measured by its content (`contentHeight`), never by the height the row may stretch
 * it to, so nothing measured depends on the card this sizes.
 */
export function useRailSpace(split: boolean) {
  const [first, setFirst] = useState<HTMLElement | null>(null);
  const [last, setLast] = useState<HTMLElement | null>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [space, setSpace] = useState<number>();
  const [give, setGive] = useState(HAIR);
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
    const card = split ? rail.firstElementChild : null;
    const measure = () => {
      const style = getComputedStyle(rail);
      // Below 3xl the row is a grid of two tracks once it is 44rem wide, of one below.
      const layout: RailLayout = beside?.matches
        ? "beside"
        : style.gridTemplateColumns.trim().split(/\s+/).length === 2
          ? "halves"
          : "stacked";
      setGive(layout === "halves" ? HALVES_GIVE : HAIR);
      update(
        railSpace({
          layout,
          left:
            last.getBoundingClientRect().bottom -
            first.getBoundingClientRect().top,
          split: card ? contentHeight(card) : 0,
          gap: parseFloat(style.rowGap) || 0,
        }),
      );
    };
    measure();
    beside?.addEventListener("change", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    for (const el of [first, last, rail, card?.lastElementChild])
      if (el) observer?.observe(el);
    return () => {
      beside?.removeEventListener("change", measure);
      observer?.disconnect();
    };
  }, [first, last, rail, split, update]);

  return { first: setFirst, last: setLast, rail: setRail, space, give };
}

/**
 * A card's height by its content: its top to its last child's bottom, plus its bottom padding
 * and border. The same as its height where nothing stretches it (the 3xl rail); its natural
 * height where the row stretches it to a taller neighbour.
 */
function contentHeight(card: Element) {
  const end = card.lastElementChild;
  const box = card.getBoundingClientRect();
  if (!end) return box.height;
  const style = getComputedStyle(card);
  return (
    end.getBoundingClientRect().bottom -
    box.top +
    (parseFloat(style.paddingBottom) || 0) +
    (parseFloat(style.borderBottomWidth) || 0)
  );
}
