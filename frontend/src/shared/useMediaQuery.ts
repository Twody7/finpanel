import { useSyncExternalStore } from "react";

/** Whether a CSS media query matches, kept live. True where matchMedia does not exist. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () =>
      typeof window === "undefined" || !window.matchMedia
        ? true
        : window.matchMedia(query).matches,
  );
}
