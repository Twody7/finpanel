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

/**
 * An element's content-box width and height in px, kept current like `useElementWidth`: for
 * a drawing laid out in the element's own pixels (the Value card's plot). Undefined until the
 * element is mounted; re-renders only when either really changes.
 */
export function useElementSize<T extends Element>() {
  const [el, setEl] = useState<T | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const last = useRef<string>();
  const update = (next: { width: number; height: number } | undefined) => {
    const key = next && `${next.width}x${next.height}`;
    if (key === last.current) return;
    last.current = key;
    setSize(next);
  };
  useLayoutEffect(() => {
    if (!el) {
      update(undefined);
      return;
    }
    const box = el.getBoundingClientRect();
    update({ width: box.width, height: box.height });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        update({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, size] as const;
}
