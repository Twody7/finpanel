import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useIsFetching } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { buttonClass, Spinner } from "@/shared/ui/Button";
import { TourCard } from "@/shared/ui/tour/TourCard";
import { TourOverlay } from "@/shared/ui/tour/TourOverlay";
import {
  clipToScrollParents,
  holeFor,
  placeCard,
  type Placement,
  type Rect,
} from "@/shared/ui/tour/placement";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { AppLink } from "../AppLink";
import { useGuide } from "../guide";
import { useMarkTourSeen, useSetToursOff, useToursState } from "./api";
import { hasSteps } from "./pageTour";
import {
  IDLE,
  counter,
  firstStep,
  forDevice,
  isFirst,
  isLast,
  isRunning,
  next,
  stepAt,
  visible,
  type EndReason,
  type EngineState,
  type RunningState,
} from "./engine";
import { TOURS, subscribeTours, tourForPath, toursVersion } from "./registry";
import { TourContext, type TourApi } from "./TourContext";
import type { TourDefinition, TourId, TourStep } from "./types";
// The welcome belongs to no page module, so the engine registers it.
import "./welcome";

/** How long a step waits for its control after a route change before it is skipped. */
const WAIT_MS = 2000;
/** A wait longer than this shows a spinner. */
const SPINNER_MS = 400;
/** A page must stay settled this long (nothing fetching, no dialog, no panel) before a tour
 *  starts on it, so its controls have rendered. */
const SETTLE_MS = 150;
/** The held-open rail's width (240px) plus the 12px gap: where a rail step's card sits. */
const RAIL_LEFT = 252;
const DESKTOP = "(min-width: 768px)";
const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const trim = (path: string) =>
  path.length > 1 ? path.replace(/\/+$/, "") : path;

/** Whether the element has a layout box: one hidden by CSS at this width (the phone's Menu
 *  button on a desktop) counts as missing. */
const laidOut = (el: Element) => el.getClientRects().length > 0;

/** The step's control: the first element carrying its hook that is laid out. */
export function findTarget(target: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(
    `[data-tour="${target}"]`,
  ))
    if (laidOut(el)) return el;
  return null;
}

const reducedMotion = () => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

/** Fully on screen, and not cut by a scrolled strip around it. */
function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const clipped = clipToScrollParents(el, rectOf(r));
  return (
    r.top >= 16 &&
    r.bottom <= window.innerHeight - 16 &&
    r.left >= 0 &&
    r.right <= window.innerWidth &&
    clipped.width >= r.width &&
    clipped.height >= r.height
  );
}

/** Scrolls the control into view inside its own scroll containers. One inside a horizontal
 *  strip wider than the window (Admin's sections at phone width) is scrolled to its start. */
function scrollToTarget(el: Element, block: ScrollLogicalPosition) {
  const r = el.getBoundingClientRect();
  const clipped = clipToScrollParents(el, rectOf(r));
  el.scrollIntoView({
    block,
    inline: clipped.width < r.width ? "start" : "nearest",
    behavior: reducedMotion() ? "auto" : "smooth",
  });
}

const rectOf = (r: DOMRect): Rect => ({
  top: r.top,
  left: r.left,
  width: r.width,
  height: r.height,
});

/** Watches the page until `check` says yes (it is also asked on resizes and at the end of
 *  animations, which a MutationObserver doesn't see). Returns the cleanup. */
function watch(check: () => boolean): () => void {
  const run = () => {
    if (check()) stop();
  };
  const mo = new MutationObserver(run);
  mo.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  window.addEventListener("resize", run);
  document.addEventListener("animationend", run, true);
  document.addEventListener("transitionend", run, true);
  function stop() {
    mo.disconnect();
    window.removeEventListener("resize", run);
    document.removeEventListener("animationend", run, true);
    document.removeEventListener("transitionend", run, true);
  }
  return stop;
}

const focusable = (el: HTMLElement | null): el is HTMLElement =>
  !!el &&
  el !== document.body &&
  el.isConnected &&
  !el.closest("[inert], [hidden]") &&
  (typeof el.checkVisibility !== "function" || el.checkVisibility());

/**
 * Focus back where it was when the tour began, if that is still usable. Else, for a run
 * started from the phone drawer (closed since), the Menu button that opens it. Else the page.
 */
function restoreFocus(saved: HTMLElement | null, menu: boolean) {
  const menuButton = menu
    ? document.querySelector<HTMLElement>('[data-tour="welcome.menu"]')
    : null;
  const to = focusable(saved)
    ? saved
    : focusable(menuButton)
      ? menuButton
      : document.getElementById("content");
  to?.focus({ preventScroll: true });
}

/**
 * The steps from `from` on that are on this page (no `route`, or `path`) and whose control
 * isn't there, up to the first click step that moves to another page. The steps after a click
 * without `to` (the phone's Menu) are in the drawer it opens, not laid out yet: their control
 * counts as there when it is in the page at all (a page the drawer doesn't list has no entry).
 */
function absentHere(steps: TourStep[], from: number, path: string): number[] {
  const out: number[] = [];
  let inDrawer = false;
  for (let i = from; i < steps.length; i++) {
    const s = steps[i] as TourStep;
    if (s.route && trim(s.route) !== path) break;
    if (
      s.target &&
      !(inDrawer
        ? document.querySelector(`[data-tour="${s.target}"]`)
        : findTarget(s.target))
    )
      out.push(i);
    if (s.kind === "click") {
      if (s.to) break;
      inDrawer = true;
    }
  }
  return out;
}

type Found = { key: string; el: HTMLElement | null };
type Layout = {
  key: string;
  hole: (Rect & { radius: number }) | null;
  placement: Placement;
};

/** A card's identity: the run, the tour and the step (by id, so a crossing of the breakpoint
 *  that refilters the steps keeps the step it was on). */
const keyOf = (s: RunningState, run: number) =>
  `${run}:${s.tour}:${s.phase === "opening" ? "" : stepAt(s).id}`;

/**
 * The tour engine's effects, around the pure logic in `engine.ts`: it starts a page's tour on
 * a first visit, follows the router, finds and measures each step's control, moves the focus,
 * traps Tab, and renders the overlay and card (into the open phone drawer's slot, else the
 * body). Mounted inside the signed-in shell (router.tsx), so it never runs on the setup
 * wizard, sign-in or first sign-in screens.
 */
export function TourProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = trim(useRouterState({ select: (s) => s.location.pathname }));
  const tours = useToursState();
  const markSeen = useMarkTourSeen();
  const setToursOff = useSetToursOff();
  const guide = useGuide();
  const desktop = useMediaQuery(DESKTOP);
  const fetching = useIsFetching();

  const [state, dispatch] = useReducer(next, IDLE);
  /** Counts the runs, so a second run never reuses the first's element or placement. */
  const run = useRef(0);
  const running = isRunning(state) ? state : null;
  const key = running ? keyOf(running, run.current) : "";
  const step: TourStep | null =
    running?.phase === "step" ? stepAt(running) : null;
  const def: TourDefinition | undefined = running
    ? TOURS.get(running.tour)
    : undefined;

  // Read inside listeners and timers, which must see the latest values.
  const stateRef = useRef(state);
  stateRef.current = state;
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const fetchingRef = useRef(fetching);
  fetchingRef.current = fetching;
  /** A replay asked for while the page was still loading: it starts once the page settles. */
  const [pendingReplay, setPendingReplay] = useState<{
    id: TourId;
    returnTo?: "menu";
  } | null>(null);
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;

  /** Where focus was when the tour began. */
  const savedFocus = useRef<HTMLElement | null>(null);
  /** No tour starts on its own on this path (a tour just ended or gave up here). */
  const blocked = useRef<string | null>(null);
  /** The path a tour last ended on, until the next route change: the page's own tour, kept
   *  from starting there, is what Show me around offers (`held`). */
  const [endedOn, setEndedOn] = useState<string | null>(null);
  /** The path the tour itself is moving to; any other route change ends it. */
  const navigatingTo = useRef<string | null>(null);
  /** A click step's `to`: the tour moves on once it has rendered. */
  const advanceOn = useRef<string | null>(null);
  const clock = useRef({ startedAt: 0, movedAt: 0 });
  const drawer = useRef<{ open: () => void; close: () => void } | null>(null);
  const drawerByTour = useRef(false);
  /** The hook of the click step that opened the drawer (the phone's Menu button). */
  const drawerOpener = useRef<string | null>(null);
  /** Set the moment a tour is told to end, before its state has re-rendered: effects still
   *  running in that commit must not move it on (or navigate back to its page). */
  const ending = useRef(false);
  /** Stops the watch a click step without `to` left running (see advanceWhenNextShows). */
  const stopAdvanceWatch = useRef<(() => void) | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  /** The run was started from the phone drawer: focus may go back to Menu after it. */
  const fromDrawer = useRef(false);
  /** Where focus goes once the tour's layers are gone and the page has re-rendered. */
  const pendingFocus = useRef<{
    el: HTMLElement | null;
    menu: boolean;
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  /** As of the last commit: a tour runs with nothing drawn yet (its opening card has nothing
   *  to count). Written by an effect declared after the router's, so on a route change the
   *  router reads what was on screen before it. */
  const nothingDrawn = useRef(false);
  /** The page the tour began on: the opening card counts the steps absent there. */
  const startPath = useRef("");

  // ---- The API ------------------------------------------------------------------------

  const start = useCallback<TourApi["start"]>((id, opts) => {
    if (isRunning(stateRef.current)) return;
    const d = TOURS.get(id);
    if (!d) return;
    // A replay counts what isn't on the page as missing: wait until the page has loaded, or
    // a control still to come (Expenses' month switcher) would be skipped.
    if (opts?.replay && fetchingRef.current > 0) {
      setPendingReplay({ id, returnTo: opts.returnTo });
      return;
    }
    startPath.current = pathRef.current;
    savedFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    clock.current = { startedAt: Date.now(), movedAt: clock.current.movedAt };
    drawerByTour.current = false;
    drawerOpener.current = null;
    navigatingTo.current = null;
    advanceOn.current = null;
    ending.current = false;
    stopAdvanceWatch.current?.();
    run.current += 1;
    setFound(null);
    setLayout(null);
    const phone = !desktopRef.current;
    const replay = !!opts?.replay;
    fromDrawer.current = opts?.returnTo === "menu";
    dispatch({
      type: "start",
      def: d,
      replay,
      phone,
      // A replay runs on a page already loaded: what isn't there now won't come.
      missing: replay
        ? absentHere(forDevice(d.steps, phone), firstStep(d), pathRef.current)
        : undefined,
    });
  }, []);

  // The replay held above starts once nothing has fetched for SETTLE_MS; leaving the page
  // drops it.
  useEffect(() => {
    if (!pendingReplay || fetching > 0) return;
    const timer = setTimeout(() => {
      setPendingReplay(null);
      start(pendingReplay.id, {
        replay: true,
        returnTo: pendingReplay.returnTo,
      });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pendingReplay, fetching, start]);
  useEffect(() => setPendingReplay(null), [pathname]);

  const end = useCallback((reason: EndReason) => {
    blocked.current = pathRef.current;
    ending.current = true;
    dispatch({ type: "end", reason });
  }, []);

  const drawerSlot = useCallback((el: HTMLElement | null) => setSlot(el), []);
  const registerDrawer = useCallback<TourApi["registerDrawer"]>(
    (open, close) => {
      drawer.current = { open, close };
    },
    [],
  );

  const holdsRail = !!step && !!step.target && !!def?.holdsRail && desktop;

  // The page's own tour, kept from starting because another tour ended here: offered by Show
  // me around from the first render after that end, until it is seen. Never while a run is
  // on screen or ending (its seen mark is written with the reset), with tours off, or when it
  // has nothing to show on this device.
  const pageTour = tourForPath(pathname);
  const pageDef = pageTour ? TOURS.get(pageTour) : undefined;
  const held: TourId | null =
    state.phase === "idle" &&
    !pendingReplay &&
    !tours.off &&
    endedOn === pathname &&
    !!pageDef &&
    !tours.seen.includes(pageDef.id) &&
    hasSteps(pageDef, !desktop)
      ? pageDef.id
      : null;

  const api = useMemo<TourApi>(
    () => ({
      running: running?.tour ?? null,
      held,
      start,
      holdsRail,
      drawerSlot,
      registerDrawer,
    }),
    [running?.tour, held, start, holdsRail, drawerSlot, registerDrawer],
  );

  // ---- Ending ---------------------------------------------------------------------------

  /** The ended state already handled: closing the drawer drops its slot, which runs this
   *  effect again before the reset has rendered, and that second run must change nothing (it
   *  would mark the tour again and send the focus to the page instead of the Menu button). */
  const handledEnd = useRef<EngineState | null>(null);
  useEffect(() => {
    if (state.phase !== "ended" || handledEnd.current === state) return;
    handledEnd.current = state;
    // A tour that comes due here now waits for a later visit (one at a time). Go to Accounts
    // is on its way to the page whose tour comes due on arrival.
    if (state.reason !== "goToAccounts") {
      blocked.current = pathRef.current;
      setEndedOn(pathRef.current);
    }
    // In the same effect as the reset: the run is never off screen with its tour unseen.
    if (state.markSeen) markSeen(state.tour);
    if (state.setOff) setToursOff(true);
    navigatingTo.current = null;
    advanceOn.current = null;
    stopAdvanceWatch.current?.();
    // The tour opened the phone drawer: it closes, and the focus goes to the Menu button.
    const closeDrawer = drawerByTour.current && slot !== null;
    drawerByTour.current = false;
    if (closeDrawer) drawer.current?.close();
    const opener =
      closeDrawer && drawerOpener.current
        ? findTarget(drawerOpener.current)
        : null;
    pendingFocus.current = {
      el: opener ?? savedFocus.current,
      menu: fromDrawer.current,
    };
    savedFocus.current = null;
    dispatch({ type: "reset" });
  }, [state, markSeen, setToursOff, slot]);

  // After the reset has rendered, on the next frame.
  useEffect(() => {
    if (state.phase !== "idle" || !pendingFocus.current) return;
    const { el, menu } = pendingFocus.current;
    pendingFocus.current = null;
    const raf = requestAnimationFrame(() => {
      if (!isRunning(stateRef.current)) restoreFocus(el, menu);
    });
    return () => cancelAnimationFrame(raf);
  }, [state.phase]);

  // ---- The router ---------------------------------------------------------------------

  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    clock.current.movedAt = Date.now();
    if (blocked.current !== pathname) blocked.current = null;
    setEndedOn((p) => (p === pathname ? p : null));
    if (ending.current || !isRunning(stateRef.current)) {
      navigatingTo.current = null;
      return;
    }
    if (nothingDrawn.current) {
      // Nothing was shown yet: the tour goes quietly, unmarked, and may come due again.
      navigatingTo.current = null;
      dispatch({ type: "reset" });
      return;
    }
    if (navigatingTo.current === pathname) {
      navigatingTo.current = null;
      if (advanceOn.current === pathname) {
        advanceOn.current = null;
        dispatch({ type: "next" });
      }
      return;
    }
    // Back, a link or a typed address: the tour ends quietly (and is marked seen).
    end("external-navigation");
  }, [pathname, end]);

  const go = useCallback(
    (path: string) => {
      navigatingTo.current = trim(path);
      void router.navigate({ href: path });
    },
    [router],
  );

  // Crossing 768px: the steps are filtered again for the new device (the step on screen stays
  // when it still belongs).
  const lastDesktop = useRef(desktop);
  useEffect(() => {
    if (lastDesktop.current === desktop) return;
    lastDesktop.current = desktop;
    const s = stateRef.current;
    if (ending.current || !isRunning(s)) return;
    const d = TOURS.get(s.tour);
    if (d) dispatch({ type: "device", def: d, phone: !desktop });
  }, [desktop]);

  // Unmounting (sign-out): nothing keeps watching the page.
  useEffect(() => () => stopAdvanceWatch.current?.(), []);

  // ---- Auto start ---------------------------------------------------------------------

  const seenKey = tours.seen.join(",");
  const [holdTick, setHoldTick] = useState(0);
  // A page's tour registers when its lazy module loads, possibly after everything else here
  // has settled (all its data cached): look again then.
  const registered = useSyncExternalStore(subscribeTours, toursVersion);
  useEffect(() => {
    if (running || tours.off || fetching > 0 || guide.open) return;
    if (blocked.current === pathname) return;
    const id = tourForPath(pathname);
    if (!id || seenKey.split(",").includes(id)) return;
    const d = TOURS.get(id);
    if (!d) return;
    if (document.querySelector("dialog[open]")) {
      // Held: look again once every dialog has closed. A route change cancels it.
      return watch(() => {
        if (document.querySelector("dialog[open]")) return false;
        setHoldTick((n) => n + 1);
        return true;
      });
    }
    const timer = setTimeout(() => {
      if (document.querySelector("dialog[open]")) {
        setHoldTick((n) => n + 1);
        return;
      }
      if (!hasSteps(d, !desktopRef.current)) {
        blocked.current = pathname;
        return;
      }
      start(id);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [
    running,
    tours.off,
    fetching,
    guide.open,
    pathname,
    seenKey,
    holdTick,
    registered,
    start,
  ]);

  // ---- The opening card -----------------------------------------------------------------

  const [domTick, setDomTick] = useState(0);
  const opening = running?.phase === "opening";
  useEffect(() => {
    if (!opening) return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setDomTick((n) => n + 1));
    });
    mo.observe(document.body, { subtree: true, childList: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [opening]);
  /** The steps on this page whose control isn't there: the opening card doesn't count them,
   *  and Start skips them. */
  const absent = useMemo(() => {
    if (!running || running.phase !== "opening") return [];
    void domTick;
    return absentHere(
      running.steps,
      firstStep(running),
      startPath.current,
    ).filter((i) => !running.missing.includes(i));
  }, [running, domTick]);
  const openingCount = running ? visible(running).length - absent.length : 0;
  const emptyOpening = opening && openingCount === 0;
  useEffect(() => {
    nothingDrawn.current = emptyOpening;
  }, [emptyOpening]);
  /** The address moved and not by the tour's doing: nothing is drawn on the new page, not
   *  even for the frame before the router effect ends or resets the tour. */
  const strayed =
    !!running &&
    pathname !== lastPath.current &&
    navigatingTo.current !== pathname;
  // Nothing to show yet: wait for the page, then give up without opening (or marking).
  useEffect(() => {
    if (!emptyOpening) return;
    const timer = setTimeout(() => {
      blocked.current = pathRef.current;
      dispatch({ type: "reset" });
    }, WAIT_MS);
    // Esc on the page meanwhile is the page's: the tour only goes, unmarked.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      blocked.current = pathRef.current;
      dispatch({ type: "reset" });
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [emptyOpening]);

  // ---- Finding the step's control ---------------------------------------------------------

  const [spinKey, setSpinKey] = useState("");
  useEffect(() => {
    const s = stateRef.current;
    if (ending.current || !isRunning(s) || s.phase !== "step") return;
    const k = keyOf(s, run.current);
    const st = stepAt(s);
    if (st.route && trim(st.route) !== pathname) {
      // Back, Next or the first step of a replay on another page: go there first, unless a
      // click is already on its way.
      if (advanceOn.current === null && navigatingTo.current !== trim(st.route))
        go(st.route);
      return;
    }
    if (advanceOn.current !== null) return;
    if (!st.target) {
      setFound({ key: k, el: null });
      return;
    }
    const target = st.target;
    const now = findTarget(target);
    if (now) {
      setFound({ key: k, el: now });
      return;
    }
    const wait =
      Math.max(clock.current.startedAt, clock.current.movedAt) +
      WAIT_MS -
      Date.now();
    const skip = () => dispatch({ type: "missing", index: s.index });
    if (wait <= 0) {
      skip();
      return;
    }
    const spinner =
      wait > SPINNER_MS
        ? setTimeout(() => setSpinKey(k), SPINNER_MS)
        : undefined;
    const giveUp = setTimeout(skip, wait);
    const stop = watch(() => {
      const el = findTarget(target);
      if (!el) return false;
      clearTimeout(giveUp);
      clearTimeout(spinner);
      setFound({ key: k, el });
      return true;
    });
    return () => {
      stop();
      clearTimeout(giveUp);
      clearTimeout(spinner);
    };
  }, [key, pathname, go]);

  const ready = running
    ? running.phase === "opening"
      ? !emptyOpening
      : found?.key === key
    : false;
  const targetEl = ready ? (found?.el ?? null) : null;

  // ---- Measuring ------------------------------------------------------------------------

  const measure = useRef(() => {});
  measure.current = () => {
    const s = stateRef.current;
    if (!isRunning(s) || !ready) return;
    const st = stepAt(s);
    let hole: Layout["hole"] = null;
    let el = targetEl;
    if (s.phase === "step" && st.target) {
      if (!el?.isConnected || !laidOut(el)) el = findTarget(st.target);
      // A control with no box (hidden at this width since the window crossed 768px) gets
      // its card alone, never a cut-out drawn from a zero rect.
      if (el) {
        const box = clipToScrollParents(el, rectOf(el.getBoundingClientRect()));
        const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius);
        if (box.width > 0 && box.height > 0)
          hole = holeFor(
            box,
            st.pad ?? 6,
            Number.isFinite(radius) ? radius : 0,
          );
      }
    }
    const card = cardRef.current;
    const placement = placeCard(
      hole,
      { width: card?.offsetWidth ?? 0, height: card?.offsetHeight ?? 0 },
      { width: window.innerWidth, height: window.innerHeight },
      {
        side: st.side,
        phone: !desktop,
        railLeft:
          hole && holdsRail && el?.closest("#main-nav") ? RAIL_LEFT : undefined,
      },
    );
    const k = keyOf(s, run.current);
    setLayout((prev) =>
      prev &&
      prev.key === k &&
      JSON.stringify(prev.hole) === JSON.stringify(hole) &&
      JSON.stringify(prev.placement) === JSON.stringify(placement)
        ? prev
        : { key: k, hole, placement },
    );
  };
  const docked = layout?.placement.docked ?? null;
  useLayoutEffect(() => {
    measure.current();
  }, [key, ready, desktop, slot, holdsRail, docked]);

  // Scroll the control into view first, then follow it: resizes, scrolls, the end of the
  // rail's and the drawer's animations, and the control's own size. On a phone it is centred
  // in the part of the screen the docked card leaves free, once the card can be measured.
  useEffect(() => {
    if (!desktop || !targetEl || !laidOut(targetEl) || inView(targetEl)) return;
    scrollToTarget(targetEl, "center");
  }, [targetEl, desktop]);
  const shownForScroll = ready && layout?.key === key;
  const phoneScrolled = useRef("");
  useEffect(() => {
    if (desktop || !shownForScroll || !targetEl || !laidOut(targetEl)) return;
    if (phoneScrolled.current === key) return;
    phoneScrolled.current = key;
    const card = cardRef.current?.offsetHeight ?? 0;
    // Docked at the bottom, 16px up, with the 12px gap above it.
    const free = window.innerHeight - 16 - card - 12;
    const r = targetEl.getBoundingClientRect();
    if (r.top >= 16 && r.bottom <= free && inView(targetEl)) return;
    // Its own scrolled containers first, then the page.
    scrollToTarget(targetEl, "nearest");
    const after = targetEl.getBoundingClientRect();
    window.scrollBy({
      top: after.top + after.height / 2 - free / 2,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  }, [desktop, shownForScroll, targetEl, key]);
  useEffect(() => {
    if (!ready) return;
    let raf = 0;
    const again = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => measure.current());
    };
    window.addEventListener("resize", again);
    window.addEventListener("scroll", again, true);
    document.addEventListener("transitionend", again, true);
    document.addEventListener("animationend", again, true);
    const ro =
      targetEl && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(again)
        : null;
    if (targetEl) ro?.observe(targetEl);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", again);
      window.removeEventListener("scroll", again, true);
      document.removeEventListener("transitionend", again, true);
      document.removeEventListener("animationend", again, true);
      ro?.disconnect();
    };
  }, [ready, targetEl]);

  const shown = shownForScroll;

  // ---- Focus and keys -------------------------------------------------------------------

  const isClick = step?.kind === "click";
  useEffect(() => {
    if (!shown) return;
    if (isClick && targetEl) {
      targetEl.focus({ preventScroll: true });
      if (document.activeElement === targetEl) return;
    }
    const card = cardRef.current;
    (
      card?.querySelector<HTMLElement>("[data-tour-focus]") ??
      card?.querySelector<HTMLElement>("button")
    )?.focus({ preventScroll: true });
    // `slot`: the card moves into the drawer as it opens, a new element to focus.
  }, [shown, key, isClick, targetEl, slot]);

  // Only once something is drawn: before that the page's keys stay the page's.
  const active = !!running && !emptyOpening;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        end(stateRef.current.phase === "opening" ? "notNow" : "escape");
        return;
      }
      if (e.key !== "Tab") return;
      // One trap: the card, plus the control on a click step. Stopped here so the phone
      // drawer's own trap never sees it.
      e.preventDefault();
      e.stopPropagation();
      const items: HTMLElement[] = [];
      if (isClick && targetEl) items.push(targetEl);
      const card = cardRef.current;
      if (card) items.push(...card.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const n = items.length;
      const to =
        at < 0
          ? e.shiftKey
            ? n - 1
            : 0
          : (at + (e.shiftKey ? -1 : 1) + n) % n;
      items[to]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, end, isClick, targetEl]);

  // ---- Click steps ----------------------------------------------------------------------

  /** After a click step without `to` (the phone's Menu): move on once the next step's
   *  control is on screen, or after the usual wait. */
  const advanceWhenNextShows = useCallback(() => {
    const s = stateRef.current;
    if (!isRunning(s)) return;
    stopAdvanceWatch.current?.();
    const k = keyOf(s, run.current);
    const nextIndex = visible(s).find((i) => i > s.index);
    const target = nextIndex === undefined ? null : stepAt(s, nextIndex).target;
    let done = false;
    const cancel = () => {
      done = true;
      stop();
      clearTimeout(timer);
      if (stopAdvanceWatch.current === cancel) stopAdvanceWatch.current = null;
    };
    const advance = () => {
      if (done) return;
      cancel();
      if (
        isRunning(stateRef.current) &&
        keyOf(stateRef.current, run.current) === k
      ) {
        clock.current.movedAt = Date.now();
        dispatch({ type: "next" });
      }
    };
    const timer = setTimeout(advance, WAIT_MS);
    const stop = watch(() => {
      if (target && !findTarget(target)) return false;
      advance();
      return true;
    });
    stopAdvanceWatch.current = cancel;
    if (!target || findTarget(target)) advance();
  }, []);

  const followClick = useCallback(
    (viaNext: boolean) => {
      const s = stateRef.current;
      if (!isRunning(s) || s.phase !== "step") return;
      const st = stepAt(s);
      if (st.to) {
        const to = trim(st.to);
        if (pathRef.current === to) {
          dispatch({ type: "next" });
          return;
        }
        advanceOn.current = to;
        navigatingTo.current = to;
        if (viaNext) void router.navigate({ href: st.to });
        return;
      }
      drawerByTour.current = true;
      drawerOpener.current = st.target;
      if (viaNext) drawer.current?.open();
      advanceWhenNextShows();
    },
    [router, advanceWhenNextShows],
  );

  // Matched by its hook, not the element found, so a control re-rendered since still counts.
  const clickTarget = shown && isClick ? (step?.target ?? null) : null;
  useEffect(() => {
    if (!clickTarget) return;
    const onClick = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest(`[data-tour="${clickTarget}"]`)
      )
        followClick(false);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [clickTarget, followClick]);

  // ---- The card's buttons -----------------------------------------------------------------

  const onNext = () => {
    const s = stateRef.current;
    if (!isRunning(s)) return;
    if (s.phase === "opening") {
      dispatch({ type: "begin", missing: absent });
      return;
    }
    if (stepAt(s).kind === "click") return followClick(true);
    if (isLast(s)) end("done");
    else dispatch({ type: "next" });
  };
  const onBack = () => {
    const s = stateRef.current;
    if (!isRunning(s) || s.phase !== "step") return;
    const back = [...visible(s)].reverse().find((i) => i < s.index);
    const to = back === undefined ? null : stepAt(s, back);
    // A click's move still on its way no longer advances the tour.
    advanceOn.current = null;
    stopAdvanceWatch.current?.();
    // Back onto the Menu step: the drawer the tour opened closes again.
    if (to?.kind === "click" && !to.to && drawerByTour.current) {
      drawerByTour.current = false;
      drawer.current?.close();
    }
    dispatch({ type: "back" });
  };

  // ---- Rendering ------------------------------------------------------------------------

  // Only an open drawer's slot: one left in a closed (hidden) drawer would draw the tour
  // where nothing shows while it traps the page.
  const drawerOpen =
    !!slot && slot.isConnected && laidOut(slot.parentElement ?? slot);
  let overlay: ReactNode = null;
  if (running && !emptyOpening && !strayed) {
    const tour: TourId = running.tour;
    const textOf = (s: TourStep, part: "title" | "body" | "action") =>
      t(`tours.${tour}.${s.id}.${part}`);
    let card: ReactNode = null;
    if (ready) {
      const placement = shown
        ? layout.placement
        : { top: 0, left: 0, docked: null };
      if (running.phase === "opening") {
        const intro = stepAt(running, 0);
        card = (
          <TourCard
            ref={cardRef}
            mode="opening"
            tourName={t(`tours.${tour}.name`)}
            title={textOf(intro, "title")}
            body={textOf(intro, "body")}
            icon={def?.icon}
            stepsLabel={t("tours.common.steps", { count: openingCount })}
            onNext={onNext}
            nextLabel="next"
            nextVariant="primary"
            onEnd={() => end("notNow")}
            onStopAll={() => end("stopAll")}
            placement={placement}
          />
        );
      } else if (step) {
        const last = isLast(running);
        const fromTarget =
          step.titleFromTarget && targetEl
            ? targetEl.textContent?.trim() ||
              targetEl.getAttribute("aria-label")?.trim() ||
              ""
            : "";
        card = (
          <TourCard
            ref={cardRef}
            mode="step"
            tourName={t(`tours.${tour}.name`)}
            title={fromTarget || textOf(step, "title")}
            body={textOf(step, "body")}
            count={counter(running)}
            action={isClick ? textOf(step, "action") : undefined}
            onBack={isFirst(running) ? undefined : onBack}
            onNext={onNext}
            nextLabel={last ? "done" : "next"}
            nextVariant={isClick || step.extra ? "secondary" : "primary"}
            onEnd={() => end("close")}
            extra={
              step.extra ? (
                <AppLink
                  to={step.extra.to}
                  className={buttonClass("primary", "sm")}
                  onClick={() => end("goToAccounts")}
                >
                  {t(step.extra.labelKey)}
                </AppLink>
              ) : undefined
            }
            placement={placement}
          />
        );
      }
    }
    overlay = (
      <>
        <TourOverlay
          hole={shown ? layout.hole : null}
          clickThrough={shown && isClick}
          ring={shown && isClick}
        />
        {!ready && spinKey === key && (
          <div
            role="status"
            className="pointer-events-none fixed inset-0 z-[71] flex items-center justify-center text-on-primary"
          >
            <Spinner className="h-6 w-6" />
            <span className="sr-only">{t("common.loading")}</span>
          </div>
        )}
        {card && (
          // Laid out unseen first, so the card can be measured before it is placed.
          <div className={shown ? undefined : "invisible"}>{card}</div>
        )}
      </>
    );
  }

  return (
    <TourContext.Provider value={api}>
      {children}
      {/* Inside the open drawer's slot, both layers share its stacking context: the drawer
          (z-40) would otherwise sit the card under a body-level overlay. */}
      {overlay &&
        createPortal(overlay, drawerOpen && slot ? slot : document.body)}
    </TourContext.Provider>
  );
}
