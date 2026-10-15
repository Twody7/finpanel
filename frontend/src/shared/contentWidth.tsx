import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useMediaQuery } from "./useMediaQuery";
import { remPx } from "./useElementWidth";

/** The page column's width, measured, for the components that switch layout on it. */
type WidthStore = {
  get: () => number | undefined;
  subscribe: (listener: () => void) => () => void;
};

const ContentWidthContext = createContext<WidthStore | null>(null);

function createStore(): WidthStore & { set: (w: number | undefined) => void } {
  let width: number | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => width,
    set: (next) => {
      if (next === width) return;
      width = next;
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Measures `<main>` (pass `ref` to it) and gives its width to `useContentAtLeast` below it.
 * The page column is narrower than the window by the sidebar and, when docked, the guide
 * panel; a layout that needs room asks the column, not the viewport.
 */
export function ContentWidthProvider({
  children,
}: {
  children: (ref: (el: HTMLElement | null) => void) => ReactNode;
}) {
  const [store] = useState(createStore);
  const [el, setEl] = useState<HTMLElement | null>(null);
  // A layout effect: the store fills before the first paint, and consumers re-render then.
  useLayoutEffect(() => {
    if (!el) {
      store.set(undefined);
      return;
    }
    store.set(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) store.set(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, store]);
  return (
    <ContentWidthContext.Provider value={store}>
      {children(setEl)}
    </ContentWidthContext.Provider>
  );
}

const noSubscribe = () => () => {};

/**
 * Whether the page column is at least `minRem` wide. Re-renders only when the answer flips.
 * Where nothing measures it (outside the app shell, or jsdom, which lays nothing out and
 * reports 0), it falls back to the viewport query the layout used before.
 */
export function useContentAtLeast(minRem: number, fallback: string): boolean {
  const store = useContext(ContentWidthContext);
  const viewport = useMediaQuery(fallback);
  const measured = useSyncExternalStore(store?.subscribe ?? noSubscribe, () => {
    const width = store?.get();
    return width ? width >= minRem * remPx() : null;
  });
  return measured ?? viewport;
}
