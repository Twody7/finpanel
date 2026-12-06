/** Where a tour's card goes and what its cut-out frames. Pure numbers, in window pixels. */

export type Rect = { top: number; left: number; width: number; height: number };
export type Side = "bottom" | "top" | "right" | "left";

type Size = { width: number; height: number };

export type Placement = {
  top: number;
  left: number;
  /** Phone only: the card spans the window at its bottom or top edge (the numbers are then
   *  only informative; the card's own classes place it, safe area included). */
  docked: "top" | "bottom" | null;
};

/** Between the cut-out's edge and the card. */
const GAP = 12;
/** Kept free from every window edge. */
const MARGIN = 16;
const ORDER: Side[] = ["bottom", "top", "right", "left"];

const clamp = (value: number, min: number, max: number) =>
  // A card wider than the room left keeps its start edge at the margin.
  Math.max(min, Math.min(value, max));

/**
 * Desktop: the preferred `side` if the whole card fits there, else the first of bottom, top,
 * right, left that does; centred on the target along the other axis, then clamped inside the
 * margin. Nothing fits (a table taller than the window): bottom centre, 16px up. A rail step
 * (`railLeft`) sits at that left edge, centred on its entry. No target: centred.
 *
 * Phone: docked at the bottom, or at the top when the docked card would cover the target.
 */
export function placeCard(
  target: Rect | null,
  card: Size,
  viewport: Size,
  opts: { side?: Side; phone: boolean; railLeft?: number },
): Placement {
  const maxTop = viewport.height - MARGIN - card.height;
  const maxLeft = viewport.width - MARGIN - card.width;

  if (opts.phone) {
    const bottomTop = maxTop;
    if (target && target.top + target.height > bottomTop - GAP) {
      return { top: MARGIN, left: MARGIN, docked: "top" };
    }
    return { top: bottomTop, left: MARGIN, docked: "bottom" };
  }

  if (!target) {
    return {
      top: Math.max(MARGIN, (viewport.height - card.height) / 2),
      left: Math.max(MARGIN, (viewport.width - card.width) / 2),
      docked: null,
    };
  }

  const midTop = clamp(
    target.top + target.height / 2 - card.height / 2,
    MARGIN,
    maxTop,
  );
  const midLeft = clamp(
    target.left + target.width / 2 - card.width / 2,
    MARGIN,
    maxLeft,
  );

  if (opts.railLeft !== undefined) {
    return { top: midTop, left: opts.railLeft, docked: null };
  }

  const fitsAcross = card.width <= viewport.width - 2 * MARGIN;
  const fitsDown = card.height <= viewport.height - 2 * MARGIN;
  const at: Record<Side, () => Placement | null> = {
    bottom: () => {
      const top = target.top + target.height + GAP;
      return fitsAcross && top >= MARGIN && top <= maxTop
        ? { top, left: midLeft, docked: null }
        : null;
    },
    top: () => {
      const top = target.top - GAP - card.height;
      return fitsAcross && top >= MARGIN && top <= maxTop
        ? { top, left: midLeft, docked: null }
        : null;
    },
    right: () => {
      const left = target.left + target.width + GAP;
      return fitsDown && left >= MARGIN && left <= maxLeft
        ? { top: midTop, left, docked: null }
        : null;
    },
    left: () => {
      const left = target.left - GAP - card.width;
      return fitsDown && left >= MARGIN && left <= maxLeft
        ? { top: midTop, left, docked: null }
        : null;
    },
  };

  const sides = opts.side
    ? [opts.side, ...ORDER.filter((s) => s !== opts.side)]
    : ORDER;
  for (const side of sides) {
    const placed = at[side]();
    if (placed) return placed;
  }
  return {
    top: Math.max(MARGIN, maxTop),
    left: Math.max(MARGIN, (viewport.width - card.width) / 2),
    docked: null,
  };
}

/** The `--radius-xl` cap and the `--radius-lg` a square region gets (tokens.css). */
const RADIUS_MAX = 18;
const RADIUS_SQUARE = 14;

/**
 * The cut-out: the target's border box plus `padding` on every side (4 for rail and drawer
 * entries, which sit 4px apart), its corner the target's own radius plus the padding, at most
 * 18px. A square-cornered target (a tab strip, a table) gets 14px.
 */
export function holeFor(
  target: Rect,
  padding: 4 | 6,
  radius: number,
): Rect & { radius: number } {
  return {
    top: target.top - padding,
    left: target.left - padding,
    width: target.width + 2 * padding,
    height: target.height + 2 * padding,
    radius: radius > 0 ? Math.min(radius + padding, RADIUS_MAX) : RADIUS_SQUARE,
  };
}

const CLIPS = /^(auto|scroll|overlay|hidden|clip)$/;

/**
 * The part of `rect` (in window pixels) left visible by every ancestor of `el` that clips its
 * content on an axis (a horizontally scrolled strip of section links at phone width), each
 * one's padding box. An axis an ancestor doesn't clip is left as it was. Nothing visible gives
 * a zero width or height.
 */
export function clipToScrollParents(el: Element, rect: Rect): Rect {
  let top = rect.top;
  let left = rect.left;
  let right = rect.left + rect.width;
  let bottom = rect.top + rect.height;
  const root = el.ownerDocument.documentElement;
  const body = el.ownerDocument.body;
  for (
    let a = el.parentElement;
    a && a !== body && a !== root;
    a = a.parentElement
  ) {
    const style = getComputedStyle(a);
    const clipsX = CLIPS.test(style.overflowX);
    const clipsY = CLIPS.test(style.overflowY);
    if (!clipsX && !clipsY) continue;
    const box = a.getBoundingClientRect();
    if (clipsX) {
      const start = box.left + a.clientLeft;
      left = Math.max(left, start);
      right = Math.min(right, start + a.clientWidth);
    }
    if (clipsY) {
      const start = box.top + a.clientTop;
      top = Math.max(top, start);
      bottom = Math.min(bottom, start + a.clientHeight);
    }
  }
  return {
    top,
    left,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}
