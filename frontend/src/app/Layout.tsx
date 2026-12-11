import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  ChevronDown,
  Compass,
  Eye,
  EyeOff,
  Layers,
  LogOut,
  Menu,
  PanelLeftClose,
  Pin,
  Settings,
  X,
  type LucideIcon,
} from "lucide-react";
import { useChildren } from "@/features/children/api";
import { useTrackers } from "@/features/trackers/api";
import { DEFAULT_PAGES, PAGES, PAGE_ICONS, type PageKey } from "./navigation";
import { useSession, useLogout } from "@/features/auth/useSession";
import { useSetting } from "@/features/settings/useSettings";
import { useBackdropDismiss } from "@/shared/ui/backdropDismiss";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { Logo } from "@/shared/ui/Logo";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { Tooltip } from "@/shared/ui/Tooltip";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { ContentWidthProvider } from "@/shared/contentWidth";
import { useHideAmounts } from "@/shared/privacy";
import { NotificationsPanel } from "@/features/notifications/NotificationsPanel";
import {
  useNotifications,
  type NotificationTone,
} from "@/features/notifications/useNotifications";
import { useDocumentTitle } from "./useDocumentTitle";
import { GuidePanelHost } from "./guide";
import { usePageTour } from "./tours/pageTour";
import { useTour } from "./tours/TourContext";

const PIN_KEY = "sidebarPinned";
// Hover intent: open only after the pointer rests on the rail, close a moment after it
// leaves, so passing over it on the way to the content never flashes the overlay open.
const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 250;

// Each item is 40px tall; its icon sits in a 28px tile centred on the rail's 64px column,
// so nothing moves as the rail opens and the label is simply revealed beside it. Selected:
// the icon tile filled with the logo's own bars (cyan to teal to green) and a semibold
// primary label - no row fill. A deliberate departure from the kit's "primary-subtle
// background" rule, chosen by the product owner: the filled tile is a shape that marks the
// current page on its own, and a blue row around it was one accent too many. Hover keeps a
// grey row fill and no tile, so it never reads as selected.
// shrink-0: in the nav's scrolling column, items keep their height and the column scrolls
// (an overflow-hidden flex item has no floor, so many trackers squashed the page links).
const NAV_ITEM =
  "group flex h-10 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap rounded-md px-[6px] text-sm font-medium text-text-muted transition-colors hover:bg-surface-subtle hover:text-text [&.active]:font-semibold [&.active]:text-primary-subtle-text [&.active]:hover:text-primary-subtle-text";
// A tracker's name under the Trackers item: text only, under the parent's label (6px item
// padding + 28px tile + 12px gap = 46px).
const SUB_ITEM =
  "group relative flex h-8 items-center overflow-hidden whitespace-nowrap rounded-md pl-[46px] pr-2 text-sm font-medium text-text-muted transition-colors hover:bg-surface-subtle hover:text-text [&.active]:font-semibold [&.active]:text-primary-subtle-text [@media(pointer:coarse)]:h-10";
const NAV_TILE =
  "grid h-7 w-7 shrink-0 place-items-center rounded-[8px] transition-colors group-[.active]:bg-brand-bars";
const NAV_ICON =
  "h-4 w-4 text-text-muted transition-colors group-hover:text-text group-[.active]:text-brand-navy group-[.active]:group-hover:text-brand-navy";

/** A label that fades in just after the rail starts to open and out at once as it closes,
 *  instead of being wiped in by the moving edge. Always rendered, so it still names its
 *  link while hidden. */
const reveal = (shown: boolean) =>
  `transition-[opacity,transform] ${
    shown
      ? "translate-x-0 opacity-100 duration-normal delay-[60ms]"
      : "-translate-x-1 opacity-0 duration-fast"
  }`;

function readPinned(): boolean {
  try {
    return localStorage.getItem(PIN_KEY) === "true";
  } catch {
    return false;
  }
}

export function Layout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    DEFAULT_PAGES,
  );
  // Trackers shows only once one exists; its list is read only while the page is on.
  const trackersOn = enabledPages.includes("trackers");
  const activeTrackers = (
    useTrackers(false, { enabled: trackersOn }).data ?? []
  )
    .filter((tr) => !tr.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order);
  const visiblePages = PAGES.filter(
    (p) =>
      enabledPages.includes(p.key) &&
      (p.key !== "trackers" || activeTrackers.length > 0),
  );
  // "Child" for exactly one child; "Children" for none, several, or while it loads.
  const childCount = useChildren({
    enabled: enabledPages.includes("children"),
  }).data?.children.length;
  const pageLabel = (key: PageKey, labelKey: string) =>
    t(labelKey, { count: key === "children" && childCount === 1 ? 1 : 2 });
  const desktop = useMediaQuery("(min-width: 768px)");
  // Hover expansion only for a real mouse: on a touch tablet a tap goes straight to the
  // page, and labels come from pinning instead.
  const canHover = useMediaQuery("(hover: hover) and (pointer: fine)");

  // Below md the sidebar is a drawer over the content.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const drawerId = useId();
  const tour = useTour();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    setMenuOpen(false);
    setHeld(false);
  }, [pathname]);

  // From md up: a 64px icon rail that overlays the content at 240px while hovered or
  // focused, or a 240px column that pushes the content when pinned.
  const [pinned, setPinned] = useState(readPinned);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  // On a rail with no hover (a touch tablet), a tap on Trackers holds it open until a page
  // is picked, Esc, or a press outside it.
  const [held, setHeld] = useState(false);
  // The Trackers names: closed until Trackers is clicked, and closed again whenever the menu
  // folds away (owner's choice: never open by default).
  const [trackersOpen, setTrackersOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notes = useNotifications();
  const [hideAmounts, setHideAmounts] = useHideAmounts();
  // What the tour engine calls to show the phone drawer, opened as the Menu button does.
  const openDrawer = useCallback(() => {
    setTrackersOpen(false);
    setMenuOpen(true);
  }, []);
  const closeDrawer = useCallback(() => setMenuOpen(false), []);
  const { registerDrawer } = tour;
  useEffect(() => {
    registerDrawer(openDrawer, closeDrawer);
  }, [registerDrawer, openDrawer, closeDrawer]);
  const openNotifications = () => {
    // The drawer takes over: the hover rail folds away behind it.
    clearTimeout(timer.current);
    setHovered(false);
    setFocused(false);
    setMenuOpen(false);
    setNotificationsOpen(true);
  };
  const expanded =
    !desktop ||
    pinned ||
    hovered ||
    focused ||
    accountOpen ||
    held ||
    tour.holdsRail;
  const trackersShown = trackersOpen && expanded;
  useEffect(() => {
    if (!expanded) setTrackersOpen(false);
  }, [expanded]);
  useEffect(() => {
    if (!held) return;
    const onDown = (e: PointerEvent) => {
      if (!drawer.current?.contains(e.target as Node)) setHeld(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [held]);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // After Esc the rail stays shut until the pointer leaves and comes back: the pointer that
  // is still resting on it must not reopen what the person just dismissed.
  const dismissed = useRef(false);
  const schedule = (open: boolean) => {
    if (open && dismissed.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => setHovered(open),
      open ? OPEN_DELAY_MS : CLOSE_DELAY_MS,
    );
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  // Where the pointer is, tracked even while pinned: unpinning must not collapse the rail
  // out from under the pointer (or the focus) that just pressed the button.
  const pointerInside = useRef(false);
  const togglePin = () => {
    const next = !pinned;
    try {
      localStorage.setItem(PIN_KEY, String(next));
    } catch {
      /* storage unavailable: the choice lasts this visit */
    }
    if (!next) {
      setHovered(pointerInside.current);
      setFocused(drawer.current?.contains(document.activeElement) ?? false);
    }
    setPinned(next);
  };

  // Sub-paths count: /expenses/rules is still the Expenses page. A route with an optional
  // tab segment ("/expenses/{-$tab}") matches on the prefix before that segment.
  const page = PAGES.find((p) => {
    const prefix = p.path.replace("/{-$tab}", "");
    return (
      prefix === pathname ||
      (prefix !== "/" && pathname.startsWith(`${prefix}/`))
    );
  });
  useDocumentTitle(
    page
      ? pageLabel(page.key, page.labelKey)
      : t(pathname.startsWith("/admin") ? "nav.admin" : "nav.home"),
  );

  const drawerBackdrop = useBackdropDismiss(() => setMenuOpen(false));

  // An open drawer is modal: Esc closes it, Tab stays inside it, and focus goes back to the
  // menu button afterwards. The page behind is `inert` (below), so nothing there is reachable.
  useEffect(() => {
    if (!menuOpen) return;
    const panel = drawer.current;
    const opener = menuButton.current;
    panel?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
      if (e.key !== "Tab" || !panel) return;
      const items = [
        ...panel.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled])",
        ),
      ];
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [menuOpen]);

  // Keyboard users open the rail by tabbing into it and close it by tabbing out (or Esc);
  // a mouse click that focuses an item does not count, or every click would pop it open.
  const onRailFocus = (e: FocusEvent<HTMLElement>) => {
    let visible = true;
    try {
      visible = e.target.matches(":focus-visible");
    } catch {
      /* selector unsupported: treat as keyboard focus */
    }
    if (visible) setFocused(true);
  };
  const onRailBlur = (e: FocusEvent<HTMLElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) setFocused(false);
  };

  // On the collapsed rail a click opens the rail and the names at once.
  const toggleTrackers = () => {
    if (!expanded) {
      if (canHover) {
        clearTimeout(timer.current);
        dismissed.current = false;
        setHovered(true);
      } else setHeld(true);
      setTrackersOpen(true);
      return;
    }
    setTrackersOpen((open) => !open);
  };

  const trackerNav = () => {
    const labelId = `${drawerId}-trackers`;
    const listId = `${drawerId}-tracker-names`;
    const onTrackerPage = pathname.startsWith("/trackers/");
    return (
      <div key="trackers" className="flex shrink-0 flex-col">
        <button
          type="button"
          aria-expanded={trackersShown}
          aria-controls={listId}
          onClick={toggleTrackers}
          data-tour="welcome.trackers"
          // The tile is lit on any tracker page; the current page is the name's.
          className={`${NAV_ITEM} w-full text-left ${onTrackerPage ? "active" : ""}`}
        >
          <span className={NAV_TILE}>
            <Layers aria-hidden="true" className={NAV_ICON} />
          </span>
          <span id={labelId} className={reveal(expanded)}>
            {t("nav.trackers")}
          </span>
          <span className={`ml-auto mr-1 flex ${reveal(expanded)}`}>
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 text-text-muted transition-transform duration-fast group-hover:text-text ${
                trackersShown ? "" : "-rotate-90"
              }`}
            />
          </span>
        </button>
        <ul
          id={listId}
          aria-labelledby={labelId}
          hidden={!trackersShown}
          className="relative mt-0.5 flex-col gap-0.5 [&:not([hidden])]:flex"
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-1 left-[19.5px] w-px bg-border"
          />
          {activeTrackers.map((tr) => (
            <li key={tr.id}>
              <Link
                to="/trackers/{-$tab}"
                params={{ tab: tr.id }}
                className={SUB_ITEM}
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-1.5 left-[19px] hidden w-0.5 rounded-full bg-primary group-[.active]:block"
                />
                <span
                  className={`min-w-0 truncate ${reveal(expanded)}`}
                  title={tr.name}
                >
                  {tr.name}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const navLink = (
    key: string,
    to: string,
    label: string,
    Icon: LucideIcon,
  ) => (
    <Link
      key={key}
      data-tour={`welcome.${key}`}
      to={to}
      // A nav link opens the section, not whichever tab the current page is on.
      params={{ tab: undefined }}
      className={NAV_ITEM}
    >
      <span className={NAV_TILE}>
        <Icon aria-hidden="true" className={NAV_ICON} />
      </span>
      <span className={reveal(expanded)}>{label}</span>
    </Link>
  );

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-on-primary"
      >
        {t("nav.skipToContent")}
      </a>

      {/* Below md: a slim bar with the menu button and the mark. Above it the rail holds
          everything, so there is no top bar at all. */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-surface px-2 md:hidden">
        <IconButton
          ref={menuButton}
          label={t("nav.menu")}
          aria-expanded={menuOpen}
          aria-controls="main-nav"
          onClick={openDrawer}
          data-tour="welcome.menu"
          className="h-11 w-11"
          icon={<Menu aria-hidden="true" className="h-5 w-5" />}
        />
        <Link to="/" className="flex items-center rounded-md p-1">
          <Logo variant="mark" className="h-7" />
        </Link>
        {/* Phone only: on desktop the rail carries these, and two of each would be
            two controls with one name. */}
        {!desktop && (
          <div className="ml-auto flex items-center">
            <IconButton
              label={t("nav.hideAmounts")}
              aria-pressed={hideAmounts}
              onClick={() => setHideAmounts(!hideAmounts)}
              className="h-11 w-11"
              icon={
                hideAmounts ? (
                  <EyeOff aria-hidden="true" className="h-5 w-5" />
                ) : (
                  <Eye aria-hidden="true" className="h-5 w-5" />
                )
              }
            />
            <span className="relative">
              <IconButton
                label={notificationsLabel(t, notes.notifications.length)}
                onClick={openNotifications}
                data-tour="welcome.notifications"
                className="h-11 w-11"
                icon={<Bell aria-hidden="true" className="h-5 w-5" />}
              />
              <Dot
                tone={dotTone(notes.notifications)}
                className="right-2.5 top-2.5"
              />
            </span>
          </div>
        )}
      </header>

      {menuOpen && (
        <div
          // Clicking away from an open drawer closes it, as Esc does: pressed and released
          // here, not a drag that started in the drawer.
          aria-hidden="true"
          {...drawerBackdrop}
          className="fixed inset-0 z-30 bg-brand-navy/50 md:hidden"
        />
      )}

      <nav
        id="main-nav"
        ref={drawer}
        aria-label={t("nav.main")}
        onMouseEnter={() => {
          pointerInside.current = true;
          if (canHover && !pinned) schedule(true);
        }}
        onMouseLeave={() => {
          pointerInside.current = false;
          dismissed.current = false;
          if (canHover && !pinned) schedule(false);
        }}
        onFocus={desktop && !pinned ? onRailFocus : undefined}
        onBlur={desktop && !pinned ? onRailBlur : undefined}
        onKeyDown={(e) => {
          if (e.key === "Escape" && desktop && !pinned) {
            clearTimeout(timer.current);
            dismissed.current = true;
            setFocused(false);
            setHovered(false);
            setHeld(false);
          }
        }}
        // Opening glides (260ms, soft start, long settle); closing leaves quicker (180ms).
        className={`fixed inset-y-0 left-0 z-40 flex-col overflow-hidden border-r border-border bg-surface transition-[width,box-shadow] md:flex ${
          menuOpen ? "flex w-sidebar animate-drawer-in shadow-lg" : "hidden"
        } ${
          desktop
            ? expanded
              ? `w-sidebar duration-slow ease-emphasized ${pinned ? "" : "shadow-lg"}`
              : "w-rail duration-normal ease-exit"
            : ""
        }`}
      >
        <div className="relative flex h-20 shrink-0 items-center justify-between gap-2 px-3">
          {/* The mark and the full logo are stacked and crossfade, the mark on the same
              column in both, so the wordmark seems to grow out of it as the rail opens. */}
          <Link
            to="/"
            // A fixed box: the SVGs carry no intrinsic width (a squeezed flex item would
            // collapse to nothing in the 64px rail), and its focus ring must stop short of
            // the pin button.
            className="relative flex h-[62px] w-[180px] shrink-0 items-center overflow-hidden rounded-md"
          >
            <Logo
              // 40px of visible mark (1.4x the nav's icon tiles), centred on the collapsed
              // mark's column, so the crossfade reads as the mark growing in place.
              className={`-ml-[7px] h-[62px] max-w-none transition-opacity ${
                expanded
                  ? "opacity-100 duration-normal delay-[40ms]"
                  : "opacity-0 duration-fast"
              }`}
            />
            <span
              className={`absolute left-1 top-1/2 -translate-y-1/2 transition-opacity ${
                expanded
                  ? "opacity-0 duration-fast"
                  : "opacity-100 duration-normal"
              }`}
            >
              <Logo variant="mark" alt="" className="h-8 w-8" />
            </span>
          </Link>
          {menuOpen ? (
            <IconButton
              label={t("nav.closeMenu")}
              onClick={() => setMenuOpen(false)}
              className="md:hidden"
              icon={<X aria-hidden="true" className="h-5 w-5" />}
            />
          ) : (
            desktop && (
              // Only while the rail is open: hidden (not just transparent) when collapsed,
              // so it can never hold focus out of sight.
              <span
                className={`absolute right-3 top-1/2 -translate-y-1/2 ${reveal(expanded)} ${expanded ? "visible" : "invisible"}`}
              >
                <Tooltip
                  label={
                    pinned ? t("nav.collapseSidebar") : t("nav.pinSidebar")
                  }
                >
                  <IconButton
                    label={
                      pinned ? t("nav.collapseSidebar") : t("nav.pinSidebar")
                    }
                    title={undefined}
                    size="sm"
                    onClick={togglePin}
                    icon={
                      pinned ? (
                        <PanelLeftClose
                          aria-hidden="true"
                          className="h-4 w-4"
                        />
                      ) : (
                        <Pin aria-hidden="true" className="h-4 w-4" />
                      )
                    }
                  />
                </Tooltip>
              </span>
            )
          )}
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden px-3 py-2">
          {visiblePages.map((p) =>
            p.key === "trackers"
              ? trackerNav()
              : navLink(
                  p.key,
                  p.path,
                  pageLabel(p.key, p.labelKey),
                  PAGE_ICONS[p.key],
                ),
          )}
        </div>

        {/* Pinned under the scrolling links, outside them: as the rail opens and the
            tracker names appear, Hide amounts, Notifications and Admin stay under the
            pointer. */}
        <div className="shrink-0 px-3 pb-2">
          <div className="flex flex-col gap-1 border-t border-border pt-3">
            {desktop && (
              <>
                <RailButton
                  label={t("nav.hideAmounts")}
                  pressed={hideAmounts}
                  onClick={() => setHideAmounts(!hideAmounts)}
                  icon={hideAmounts ? EyeOff : Eye}
                  shown={expanded}
                />
                <RailButton
                  label={notificationsLabel(t, notes.notifications.length)}
                  visibleLabel={t("nav.notifications")}
                  onClick={openNotifications}
                  tour="welcome.notifications"
                  icon={Bell}
                  dot={dotTone(notes.notifications)}
                  shown={expanded}
                />
              </>
            )}
            {navLink("admin", "/admin/{-$tab}", t("nav.admin"), Settings)}
          </div>
        </div>

        {desktop ? (
          <AccountMenu
            expanded={expanded}
            open={accountOpen}
            onOpenChange={setAccountOpen}
          />
        ) : (
          <DrawerFooter onStartTour={() => setMenuOpen(false)} />
        )}
        {/* Only while the drawer is open: a closed drawer is hidden, and a card drawn in it
            would never show. Closing it hands the tour back to the page (drawerSlot(null)). */}
        {menuOpen && tour.running && (
          <div data-tour-slot="" ref={tour.drawerSlot} />
        )}
      </nav>

      {/* The page column (PAGE: mx-auto, max 1440px) centres in the space beside the rail,
          so with the rail closed the content is balanced in what is actually free. Pinning
          widens that space's left edge once, with a short step so the move reads as the
          click's effect; hovering never moves the content (the open rail overlays it). */}
      <div
        style={{ ["--rail-w" as string]: pinned ? "240px" : "64px" }}
        className="md:pl-[var(--rail-w)] md:transition-[padding] md:duration-normal md:ease-emphasized"
      >
        {/* The guide panel docks as the row's last child from 1024px, pushing the page
            aside rather than covering it; the page column centres in what is left. */}
        <div className="flex">
          {/* The only <main> in the app: pages render plain sections inside it. Its width
              is measured for the layouts that need room (useContentAtLeast): the window
              says nothing about what the sidebar and a docked guide leave it. */}
          <ContentWidthProvider>
            {(measure) => (
              <main
                ref={measure}
                id="content"
                tabIndex={-1}
                className="min-h-[calc(100vh-3.5rem)] min-w-0 flex-1 outline-none md:min-h-screen"
                // While the drawer is open the page behind it is out of reach, as with a dialog.
                {...(menuOpen ? { inert: "" } : {})}
              >
                {children}
              </main>
            )}
          </ContentWidthProvider>
          <GuidePanelHost />
        </div>
      </div>

      <NotificationsPanel
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        notifications={notes.notifications}
        onDismiss={notes.dismiss}
        onDismissAll={notes.dismissAll}
      />
    </div>
  );
}

type DotTone = "critical" | "warning" | "setup" | null;

/** The bell's dot: red while anything critical is open, amber for warnings, blue when only
 *  reminders are left (setup, a disconnected bank); none when all clear. Its meaning is
 *  also in the bell's name. */
function dotTone(list: { tone: NotificationTone }[]): DotTone {
  if (list.some((n) => n.tone === "critical")) return "critical";
  if (list.some((n) => n.tone === "warning")) return "warning";
  return list.length ? "setup" : null;
}

function Dot({ tone, className = "" }: { tone: DotTone; className?: string }) {
  if (!tone) return null;
  const colour =
    tone === "critical"
      ? "bg-danger"
      : tone === "warning"
        ? "bg-warning"
        : "bg-primary";
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute h-2 w-2 rounded-full ring-2 ring-surface ${colour} ${className}`}
    />
  );
}

function notificationsLabel(
  t: (key: string, opts?: Record<string, unknown>) => string,
  count: number,
) {
  return count ? t("nav.notificationsNew", { count }) : t("nav.notifications");
}

/** A rail item that is an action rather than a page: same rhythm as the nav links. */
function RailButton({
  label,
  visibleLabel,
  icon: Icon,
  onClick,
  pressed,
  dot = null,
  shown,
  tour,
}: {
  label: string;
  /** Shorter on-screen text when the accessible name says more (the bell's count). */
  visibleLabel?: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
  dot?: DotTone;
  shown: boolean;
  /** The guided tours' `data-tour` hook. */
  tour?: string;
}) {
  return (
    <button
      type="button"
      data-tour={tour}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={NAV_ITEM}
    >
      <span
        className={`relative ${NAV_TILE} ${pressed ? "bg-surface-subtle" : ""}`}
      >
        <Icon aria-hidden="true" className={NAV_ICON} />
        <Dot tone={dot} className="-right-0.5 -top-0.5" />
      </span>
      <span aria-hidden="true" className={reveal(shown)}>
        {visibleLabel ?? label}
      </span>
    </button>
  );
}

/** The signed-in person's initials, for the account button. */
function initials(name: string) {
  return name
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 2)
    .toUpperCase();
}

/**
 * Who is signed in, the theme and the way out, behind one button at the foot of the rail.
 * A disclosure, not an ARIA menu: the panel holds a radiogroup, a line of text and a button.
 * It opens to the right of the rail; Esc, a click outside or tabbing out closes it and puts
 * focus back on the button.
 */
function AccountMenu({
  expanded,
  open,
  onOpenChange,
}: {
  expanded: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { data } = useSession();
  const logout = useLogout();
  const { start } = useTour();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const name = data?.user.username ?? "";

  const close = useCallback(
    (refocus: boolean) => {
      onOpenChange(false);
      if (refocus) trigger.current?.focus();
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        close(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, close]);

  return (
    <div className="shrink-0 border-t border-border p-3">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={t("nav.account", { name })}
        onClick={() => onOpenChange(!open)}
        className="flex h-10 w-full items-center gap-3 overflow-hidden whitespace-nowrap rounded-md text-left transition-colors hover:bg-surface-subtle"
      >
        <span
          aria-hidden="true"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-xs font-semibold text-primary-subtle-text"
        >
          {initials(name)}
        </span>
        <span
          className={`min-w-0 truncate text-sm font-medium text-text ${reveal(expanded)}`}
        >
          {name}
        </span>
      </button>
      {open && (
        // Fixed, not inside the rail's clipped box, so it can sit beside the rail.
        <div
          ref={panel}
          id={panelId}
          role="group"
          aria-label={t("nav.accountMenu")}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (
              next &&
              !e.currentTarget.contains(next) &&
              next !== trigger.current
            )
              close(false);
          }}
          className="fixed bottom-3 left-[calc(theme(spacing.sidebar)+8px)] z-50 flex w-64 animate-dialog-in flex-col gap-3 rounded-lg border border-border bg-surface p-3 shadow-md"
        >
          <p className="truncate px-1 text-xs text-text-muted">
            {t("nav.signedInAs", { name })}
          </p>
          <ThemeToggle />
          <div className="border-t border-border" />
          <Button
            variant="secondary"
            size="sm"
            className="w-full justify-start"
            icon={<Compass aria-hidden="true" className="h-4 w-4" />}
            onClick={() => {
              close(false);
              start("welcome", { replay: true });
            }}
          >
            {t("tours.common.welcomeReplay")}
          </Button>
          <PageTourItem phone={false} onStart={() => close(false)} />
          <Button
            variant="secondary"
            size="sm"
            className="w-full justify-start"
            icon={<LogOut aria-hidden="true" className="h-4 w-4" />}
            onClick={() => logout.mutate()}
          >
            {t("nav.logout")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Replays the tour of the page in view, named after it ("Expenses tour", the Dashboard tour on
 * `/`, the Accounts tour on Admin → Accounts), right below Welcome tour. Absent where the page
 * has no tour or nothing to show on this device; offered with tours off too. From the phone
 * drawer, the focus comes back to Menu when the tour ends.
 */
function PageTourItem({
  phone,
  onStart,
}: {
  phone: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const { start } = useTour();
  const id = usePageTour(phone);
  if (!id) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      className="w-full justify-start"
      icon={<Compass aria-hidden="true" className="h-4 w-4" />}
      onClick={() => {
        onStart();
        start(
          id,
          phone ? { replay: true, returnTo: "menu" } : { replay: true },
        );
      }}
    >
      {t(`tours.${id}.name`)}
    </Button>
  );
}

/** The phone drawer's foot: the same things as the account menu, inline, since a popover
 *  inside a modal drawer would only complicate its focus trap. */
function DrawerFooter({ onStartTour }: { onStartTour: () => void }) {
  const { t } = useTranslation();
  const { data } = useSession();
  const logout = useLogout();
  const { start } = useTour();
  return (
    <div className="flex shrink-0 flex-col gap-3 border-t border-border p-4">
      <ThemeToggle />
      <Button
        variant="secondary"
        size="sm"
        className="w-full justify-start"
        icon={<Compass aria-hidden="true" className="h-4 w-4" />}
        onClick={() => {
          onStartTour();
          start("welcome", { replay: true, returnTo: "menu" });
        }}
      >
        {t("tours.common.welcomeReplay")}
      </Button>
      <PageTourItem phone onStart={onStartTour} />
      <div className="flex items-center justify-between gap-2">
        {data?.user.username ? (
          <span
            className="min-w-0 truncate text-sm font-medium text-text"
            title={t("nav.signedInAs", { name: data.user.username })}
          >
            {data.user.username}
          </span>
        ) : (
          <span />
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={<LogOut aria-hidden="true" className="h-4 w-4" />}
          onClick={() => logout.mutate()}
        >
          {t("nav.logout")}
        </Button>
      </div>
    </div>
  );
}
