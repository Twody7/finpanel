import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { SIDE_PANEL_DOCKED, type SidePanelHandle } from "@/shared/ui/SidePanel";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { GdriveGuidePanel } from "@/features/gdrive/guide/GdriveGuidePanel";
import { EbGuidePanel } from "@/features/settings/ebGuide/EbGuidePanel";
import { SHORT_GUIDES } from "@/features/settings/shortGuides";
import { ShortGuidePanel } from "@/shared/guide/ShortGuidePanel";
import { GUIDE_SIGN_OUT_EVENT } from "./guideSignOut";

/** The short guides, shown whole in the panel (`ShortGuidePanel`, `SHORT_GUIDES`). */
export type ShortGuideId = "kraken" | "alpha-vantage" | "coingecko" | "brave";

/** The guides that open in the side panel. */
export type GuideId = "enable-banking" | "google-drive" | ShortGuideId;

/** What a guide's own component gets from the host. */
export type GuideContentProps = {
  /** Spread onto the guide's `<SidePanel>`, which sets its own title, subtitle and footer. */
  panel: {
    ref: RefObject<SidePanelHandle>;
    open: boolean;
    onClose: () => void;
    returnFocusTo: () => HTMLElement | null;
    returnFocus: boolean;
  };
  /** The step to show; null lets the guide pick (where the person left off, or the first to do). */
  stepId: string | null;
  setStep: (step: string) => void;
};

/** A short guide's panel: one component per guide, so swapping guides opens a new panel. */
const shortGuide = (id: ShortGuideId): ComponentType<GuideContentProps> =>
  function ShortGuide(props: GuideContentProps) {
    return <ShortGuidePanel {...props} guide={SHORT_GUIDES[id]} />;
  };

const GUIDES: Record<GuideId, ComponentType<GuideContentProps>> = {
  "enable-banking": EbGuidePanel,
  "google-drive": GdriveGuidePanel,
  kraken: shortGuide("kraken"),
  "alpha-vantage": shortGuide("alpha-vantage"),
  coingecko: shortGuide("coingecko"),
  brave: shortGuide("brave"),
};

const isGuideId = (v: unknown): v is GuideId =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(GUIDES, v);

/**
 * The pages each guide may be open on; leaving them closes it. `home` is where an entry point
 * anywhere else takes the person to open it. The setup wizard hosts the Enable Banking card on
 * one of its steps, and closes the guide on the others (`GuidePanelHost`'s `allowed`); that
 * step shows the price providers too, so their guides belong there as well.
 */
const GUIDE_PAGES: Record<GuideId, { home: string; pages: readonly string[] }> =
  {
    "enable-banking": {
      home: "/admin/integrations",
      pages: ["/admin/integrations", "/setup"],
    },
    // Only on Integrations: the setup wizard doesn't host the Google Drive card.
    "google-drive": {
      home: "/admin/integrations",
      pages: ["/admin/integrations"],
    },
    kraken: { home: "/admin/integrations", pages: ["/admin/integrations"] },
    "alpha-vantage": {
      home: "/admin/integrations",
      pages: ["/admin/integrations", "/setup"],
    },
    coingecko: {
      home: "/admin/integrations",
      pages: ["/admin/integrations", "/setup"],
    },
    brave: { home: "/admin/integrations", pages: ["/admin/integrations"] },
  };

const trimSlash = (path: string) =>
  path.length > 1 ? path.replace(/\/+$/, "") : path;

/** Whether `guide` may be open on `pathname`. */
export const guideAllowedOn = (guide: GuideId, pathname: string): boolean =>
  GUIDE_PAGES[guide].pages.includes(trimSlash(pathname));

type GuideState = {
  open: boolean;
  guideId: GuideId | null;
  stepId: string | null;
};

export type GuideApi = GuideState & {
  /** True from 1024px, where the panel sits beside the page; below, it is a full-screen sheet. */
  docked: boolean;
  /** Opens the guide (at `step` if given), or, when it is already open, goes there and moves focus into it. */
  openGuide: (id: GuideId, opts?: { step?: string }) => void;
  /**
   * Closes the panel; the guide and its step are kept. Focus goes back to where it was
   * opened from, unless `returnFocus: false` (the caller moves it, e.g. to a field).
   */
  closeGuide: (opts?: { returnFocus?: boolean }) => void;
  setStep: (step: string) => void;
  /** Moves focus into the open panel. */
  focusGuide: () => void;
};

type Internal = GuideApi & {
  panelRef: RefObject<SidePanelHandle>;
  returnFocus: RefObject<boolean>;
  /** The page being shown, stored with the state (GuideRouteSync reports it). */
  setPathname: (path: string) => void;
  /**
   * The address bar's page, the moment it changes (the router renders the new page after):
   * the panel hides on it before GuideRouteSync's close lands. Null outside a router.
   */
  here: string | null;
};

const GuideContext = createContext<Internal | null>(null);

/**
 * Per tab, so a reload keeps the panel open on the same step but a new tab starts clean. It
 * also holds the page the panel was last open on (`path`).
 */
const STORAGE_KEY = "finpanel.guide.v1";
const CLOSED: GuideState = { open: false, guideId: null, stepId: null };

function readState(): GuideState & { path: string | null } {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...CLOSED, path: null };
    const v = JSON.parse(raw) as
      (Partial<GuideState> & { path?: unknown }) | null;
    if (!v || !isGuideId(v.guideId)) return { ...CLOSED, path: null };
    return {
      open: v.open === true,
      guideId: v.guideId,
      stepId: typeof v.stepId === "string" ? v.stepId : null,
      path: typeof v.path === "string" ? v.path : null,
    };
  } catch {
    return { ...CLOSED, path: null };
  }
}

function isDocked(): boolean {
  try {
    return window.matchMedia(SIDE_PANEL_DOCKED).matches;
  } catch {
    return false;
  }
}

/**
 * The stored state, as it comes back on `pathname`. The panel comes back open only on one of
 * its guide's pages, and, as a full-screen sheet (below 1024px), only on the page it was open
 * on: elsewhere it would cover the page the person came to see. Anywhere else it comes back
 * closed, at its step, and the entry point offers to continue.
 */
function restoreState(pathname: string | null): GuideState & {
  path: string | null;
} {
  const stored = readState();
  // Outside a router (a test's providers) the page is unknown: nothing to compare.
  if (!stored.open || !stored.guideId || !pathname) return stored;
  if (
    !guideAllowedOn(stored.guideId, pathname) ||
    (stored.path !== pathname && !isDocked())
  )
    return { ...stored, open: false };
  return stored;
}

/**
 * Which guide is in the side panel, whether it is open and at which step. Mounted once at the
 * router root, so it covers the app shell and the setup wizard's own shell alike. A guide is
 * open only on its own pages (`GUIDE_PAGES`): GuideRouteSync closes it when the person leaves
 * them, and opening it from anywhere else goes to its page first. Mirrored to sessionStorage
 * (best effort).
 */
export function GuideProvider({ children }: { children: ReactNode }) {
  // The page the panel is on, for the stored state. Read from the router when the provider
  // sits inside one (the app's root route), then kept up to date by GuideRouteSync.
  const router = useRouter({ warn: false }) as {
    state: { location: { pathname: string } };
    navigate: (opts: { href: string }) => Promise<void>;
    history: {
      location: { pathname: string };
      subscribe: (cb: () => void) => () => void;
    };
  } | null;
  const subscribe = useCallback(
    (cb: () => void) => (router ? router.history.subscribe(cb) : () => {}),
    [router],
  );
  const here = useSyncExternalStore(
    subscribe,
    () => router?.history.location.pathname ?? null,
  );
  const [pathname, setPathname] = useState<string | null>(
    () => router?.state.location.pathname ?? null,
  );
  const [restored] = useState(() => restoreState(pathname));
  const [state, setState] = useState<GuideState>(() => ({
    open: restored.open,
    guideId: restored.guideId,
    stepId: restored.stepId,
  }));
  const docked = useMediaQuery(SIDE_PANEL_DOCKED);
  const panelRef = useRef<SidePanelHandle>(null);
  const returnFocus = useRef(true);
  const [focusRequest, setFocusRequest] = useState(0);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...state, path: pathname ?? restored.path }),
      );
    } catch {
      /* storage unavailable: the panel just won't survive a reload */
    }
  }, [state, pathname, restored.path]);

  useEffect(() => {
    const signedOut = () => {
      // Nothing of the signed-in page is left to take focus back to.
      returnFocus.current = false;
      setState((prev) => (prev.open ? { ...prev, open: false } : prev));
    };
    window.addEventListener(GUIDE_SIGN_OUT_EVENT, signedOut);
    return () => window.removeEventListener(GUIDE_SIGN_OUT_EVENT, signedOut);
  }, []);

  // After the render that opened or moved the panel, so the element exists.
  useLayoutEffect(() => {
    if (focusRequest) panelRef.current?.focus();
  }, [focusRequest]);

  const current = useRef(state);
  current.current = state;
  const openGuide = useCallback<GuideApi["openGuide"]>(
    (id, opts) => {
      // Away from the guide's pages (Accounts' provider error, say): go to its page, where
      // GuideRouteSync opens it from the address. Outside a router it opens in place.
      if (router && !guideAllowedOn(id, router.state.location.pathname)) {
        const search = new URLSearchParams({ guide: id });
        if (opts?.step) search.set("step", opts.step);
        void router.navigate({ href: `${GUIDE_PAGES[id].home}?${search}` });
        return;
      }
      returnFocus.current = true;
      const prev = current.current;
      if (prev.open && prev.guideId === id) {
        // Already open: the panel took focus when it opened; this time ask for it.
        setFocusRequest((n) => n + 1);
        if (opts?.step) setState({ ...prev, stepId: opts.step });
        return;
      }
      setState({ open: true, guideId: id, stepId: opts?.step ?? null });
    },
    [router],
  );
  const closeGuide = useCallback<GuideApi["closeGuide"]>((opts) => {
    returnFocus.current = opts?.returnFocus ?? true;
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  const setStep = useCallback(
    (step: string) => setState((prev) => ({ ...prev, stepId: step })),
    [],
  );
  const focusGuide = useCallback(() => panelRef.current?.focus(), []);

  const value = useMemo<Internal>(
    () => ({
      ...state,
      docked,
      openGuide,
      closeGuide,
      setStep,
      focusGuide,
      panelRef,
      returnFocus,
      setPathname,
      here,
    }),
    [state, docked, openGuide, closeGuide, setStep, focusGuide, here],
  );
  return (
    <GuideContext.Provider value={value}>{children}</GuideContext.Provider>
  );
}

function useInternal(): Internal {
  const ctx = useContext(GuideContext);
  if (!ctx) throw new Error("useGuide must be used within GuideProvider");
  return ctx;
}

export function useGuide(): GuideApi {
  return useInternal();
}

/**
 * The side panel with the active guide. Shells (Layout, the setup wizard) render it as the
 * last child of a flex row beside their content: docked, it takes its width from there.
 * It shows only on the guide's pages, and only while `allowed` (a shell hosting the guide on
 * part of itself: the wizard, on its Integrations step). Where it may not show, it closes,
 * leaving the focus where it is.
 */
export function GuidePanelHost({ allowed = true }: { allowed?: boolean }) {
  const ctx = useInternal();
  const { guideId, stepId, closeGuide, setStep, panelRef, here } = ctx;
  // Derived, not waiting for the close below: never a frame on a page it doesn't belong to.
  const onPage =
    allowed && (!guideId || here === null || guideAllowedOn(guideId, here));
  const open = ctx.open && onPage;
  const leaving = ctx.open && !onPage;
  useEffect(() => {
    if (ctx.open && !allowed) closeGuide({ returnFocus: false });
  }, [ctx.open, allowed, closeGuide]);
  const onClose = useCallback(() => closeGuide(), [closeGuide]);
  // Where focus goes when the opener is gone: the guide's entry point on this page, else the
  // page's main content (Layout's and the wizard's `#content`), never the body.
  const returnFocusTo = useCallback(
    () =>
      (guideId
        ? document.querySelector<HTMLElement>(`[data-guide-entry="${guideId}"]`)
        : null) ??
      document.getElementById("content") ??
      document.querySelector<HTMLElement>("main"),
    [guideId],
  );
  // Rendered while closed too (once a guide has been opened), so the panel sees itself close
  // and can put focus back.
  if (!guideId) return null;
  const Guide = GUIDES[guideId];
  return (
    <Guide
      // Another guide is another panel: it takes the focus as it opens, and its close
      // returns it to the button that opened it.
      key={guideId}
      panel={{
        ref: panelRef,
        open,
        onClose,
        returnFocusTo,
        returnFocus: leaving ? false : (ctx.returnFocus.current ?? true),
      }}
      stepId={stepId}
      setStep={setStep}
    />
  );
}

/** Marks the history entry the sheet added, so Back can close it. */
const SHEET_MARK = "guideSheet";

/**
 * The guide's ties to the address bar, rendered once inside the router root:
 * - leaving the guide's pages (a link, the browser's Back or Forward) closes it, as its close
 *   button does but leaving the focus to the new page. Its step is kept;
 * - `?guide=<id>[&step=<id>]` on one of that guide's pages opens it, then a replacing
 *   navigation removes the parameters (no route has to declare them). Elsewhere they are
 *   only removed;
 * - while it is a full-screen sheet, the panel adds a history entry, so the browser's Back
 *   closes the sheet instead of leaving the page. Closing it any other way takes that entry
 *   away again.
 */
export function GuideRouteSync() {
  const { open, guideId, docked, openGuide, closeGuide, setPathname } =
    useInternal();
  const router = useRouter();
  const navigate = useNavigate();
  const location = useRouterState({ select: (s) => s.location });
  const pathname = location.pathname;
  useEffect(() => setPathname(pathname), [pathname, setPathname]);
  const search = location.search as Record<string, unknown>;
  const entry = search.guide;
  const entryStep = search.step;

  useEffect(() => {
    if (open && guideId && !guideAllowedOn(guideId, pathname))
      closeGuide({ returnFocus: false });
  }, [open, guideId, pathname, closeGuide]);

  useEffect(() => {
    if (entry === undefined) return;
    if (isGuideId(entry) && guideAllowedOn(entry, pathname))
      openGuide(entry, {
        step: typeof entryStep === "string" ? entryStep : undefined,
      });
    void navigate({
      to: ".",
      search: (old: Record<string, unknown>) => ({
        ...old,
        guide: undefined,
        step: undefined,
      }),
      replace: true,
    });
  }, [entry, entryStep, pathname, openGuide, navigate]);

  const sheet = open && !docked;
  const state = location.state as Record<string, unknown> & {
    __TSR_index: number;
  };
  const marked = state[SHEET_MARK] === true;
  const index = state.__TSR_index;
  const href = location.href;
  // The history index of the entry the sheet added, and whether that push has yet to show
  // up in the router's location (until it does, the location still reads the old entry).
  const mark = useRef<number | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    // Wait for the entry parameters to be gone, or the added entry would carry them.
    if (entry !== undefined) return;
    if (marked) {
      pending.current = false;
      mark.current = index;
      // Closed (or docked) while on its own entry: take it away. It has the same address,
      // so this changes nothing on screen.
      if (!sheet) {
        mark.current = null;
        router.history.back();
      }
      return;
    }
    if (!sheet) {
      // Closed away from its entry (a link followed inside it left the page and closed it):
      // that entry is history now, and the next sheet adds its own.
      mark.current = null;
      pending.current = false;
      return;
    }
    // StrictMode's second run, or a render before the push lands: never push twice.
    if (pending.current) return;
    if (mark.current === null) {
      pending.current = true;
      mark.current = index + 1;
      router.history.push(href, { [SHEET_MARK]: true });
    } else if (index < mark.current) {
      // Back went past the sheet's entry.
      mark.current = null;
      closeGuide();
    }
    // Above the mark: a move that stayed on the guide's page.
  }, [entry, marked, sheet, index, href, router, closeGuide]);

  return null;
}
