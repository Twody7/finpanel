import { useEffect, useState, type RefObject } from "react";

/**
 * Which horizontal edges of a scroller have more content past them. Re-read on scroll and
 * whenever the scroller or the table inside it changes size.
 */
export function useOverflowEdges(ref: RefObject<HTMLElement>) {
  const [edges, set] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const max = el.scrollWidth - el.clientWidth;
      const next = { left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
      set((p) => (p.left === next.left && p.right === next.right ? p : next));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(read);
      ro.observe(el);
      // The table: its width changes with the columns and months shown.
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    return () => {
      el.removeEventListener("scroll", read);
      ro?.disconnect();
    };
  }, [ref]);
  return { ...edges, overflowing: edges.left || edges.right };
}
