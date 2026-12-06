import type { CSSProperties, MouseEvent } from "react";
import type { Rect } from "./placement";

type Hole = Rect & { radius: number };

// The cut-out glides to the next target; under reduced motion it jumps (the transition is
// removed, not shortened). Written out whole: Tailwind only generates classes it finds as
// literal text.
const GLIDE =
  "transition-[top,left,width,height,border-radius] duration-normal ease-emphasized motion-reduce:transition-none";

/** A press on the grey keeps focus where it is (on the card) and does nothing else: a stray
 *  tap mustn't lose the person's place. */
const hold = (e: MouseEvent) => e.preventDefault();

/**
 * The tour's grey layer, over everything but the card (`z-[70]`, the card `z-[71]`).
 *
 * Four transparent panes around the hole take every pointer event; the hole takes them too on
 * a look-only step and lets them through to the control under it on a click step
 * (`clickThrough`), which a box-shadow alone could not do. The grey itself is the hole's own
 * shadow spread over the window, so the cut-out keeps its rounded corners; it is the dialog
 * backdrop's colour and opacity (`brand-navy/50`), as is the single pane drawn when there is
 * no hole (an opening card, a centred step). In dark mode that navy is barely darker than the
 * page (it can even lighten it), so the grey there is the page's own `background` at 80%.
 * `ring`: a 2px primary edge, on click steps only.
 */
export function TourOverlay({
  hole,
  clickThrough,
  ring,
}: {
  hole: Hole | null;
  clickThrough: boolean;
  ring: boolean;
}) {
  if (!hole) {
    return (
      <div
        aria-hidden="true"
        onMouseDown={hold}
        className="pointer-events-auto fixed inset-0 z-[70] animate-fade-in bg-brand-navy/50 motion-reduce:animate-none dark:bg-background/80"
      />
    );
  }

  const top = Math.max(0, hole.top);
  const below = Math.max(0, hole.top + hole.height);
  const height = Math.max(0, below - top);
  const panes: [string, CSSProperties][] = [
    ["top", { top: 0, left: 0, right: 0, height: top }],
    ["bottom", { top: below, left: 0, right: 0, bottom: 0 }],
    ["left", { top, height, left: 0, width: Math.max(0, hole.left) }],
    [
      "right",
      { top, height, left: Math.max(0, hole.left + hole.width), right: 0 },
    ],
  ];

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[70] overflow-hidden animate-fade-in motion-reduce:animate-none"
    >
      <div
        data-pane="hole"
        onMouseDown={clickThrough ? undefined : hold}
        style={{
          top: hole.top,
          left: hole.left,
          width: hole.width,
          height: hole.height,
          borderRadius: hole.radius,
        }}
        className={`absolute shadow-[0_0_0_200vmax] shadow-brand-navy/50 dark:shadow-background/80 ${GLIDE} ${
          clickThrough ? "pointer-events-none" : "pointer-events-auto"
        }`}
      >
        {ring && (
          <div
            data-pane="ring"
            className="pointer-events-none absolute inset-0 rounded-[inherit] border-2 border-primary"
          />
        )}
      </div>
      {panes.map(([name, style]) => (
        <div
          key={name}
          data-pane={name}
          onMouseDown={hold}
          style={style}
          className={`pointer-events-auto absolute ${GLIDE}`}
        />
      ))}
    </div>
  );
}
