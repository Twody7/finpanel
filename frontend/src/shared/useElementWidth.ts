import { useLayoutEffect, useRef, useState } from "react";

/**
 * An element's content-box width in px, kept current with a ResizeObserver: the width a
 * container query on it sees. Pass the returned callback as the element's `ref`. Undefined
 * until the element is mounted. Re-renders only when the width really changes.
 */
export function useElementWidth<T extends Element>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState<number>();
  // The last width set: an unchanged one sets nothing, so a resize that moves nothing
  // re-renders nothing.
  const last = useRef<number>();
  const update = (next: number | undefined) => {
    if (next === last.current) return;
    last.current = next;
    setWidth(next);
  };
  // A layout effect, so the first paint already has the width.
  useLayoutEffect(() => {
    if (!el) {
      update(undefined);
      return;
    }
    update(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

/** The px in one rem, as container queries in rem measure it. */
export function remPx() {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}
