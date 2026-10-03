import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeftRight,
  House,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  TrendingUp,
  X,
  type LucideIcon,
} from "lucide-react";
import { PAGES, type PageKey } from "./navigation";
import { useSession, useLogout } from "@/features/auth/useSession";
import { useSetting } from "@/features/settings/useSettings";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { Logo } from "@/shared/ui/Logo";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { useDocumentTitle } from "./useDocumentTitle";

const ICONS: Record<PageKey, LucideIcon> = {
  home: House,
  expenses: ReceiptText,
  transfers: ArrowLeftRight,
  investments: TrendingUp,
};

// Selected: the kit's primary-subtle ground with primary text and icon, plus weight, so the
// current page never rests on colour alone.
const NAV_ITEM =
  "group flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium text-text-muted transition-colors hover:bg-surface-subtle hover:text-text [&.active]:bg-primary-subtle [&.active]:font-semibold [&.active]:text-primary-subtle-text";
const NAV_ICON =
  "h-[18px] w-[18px] shrink-0 text-text-muted transition-colors group-hover:text-text group-[.active]:text-primary-subtle-text";

export function Layout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    PAGES.map((p) => p.key),
  );
  const visiblePages = PAGES.filter((p) => enabledPages.includes(p.key));

  // Below md the sidebar is a drawer over the content; above it, a permanent column.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setMenuOpen(false), [pathname]);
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
    t(
      page
        ? page.labelKey
        : pathname.startsWith("/admin")
          ? "nav.admin"
          : "nav.home",
    ),
  );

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

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-on-primary"
      >
        {t("nav.skipToContent")}
      </a>

      {/* Below md: a slim bar with the menu button and the mark. Above it the sidebar holds
          everything, so there is no top bar at all. */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-surface px-2 md:hidden">
        <IconButton
          ref={menuButton}
          label={t("nav.menu")}
          aria-expanded={menuOpen}
          aria-controls="main-nav"
          onClick={() => setMenuOpen(true)}
          className="h-11 w-11"
          icon={<Menu aria-hidden="true" className="h-5 w-5" />}
        />
        <Link to="/" className="flex items-center rounded-md p-1">
          <Logo variant="mark" className="h-7" />
        </Link>
      </header>

      {menuOpen && (
        <div
          // Clicking away from an open drawer closes it, as Esc does.
          aria-hidden="true"
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-30 bg-brand-navy/50 md:hidden"
        />
      )}

      <nav
        id="main-nav"
        ref={drawer}
        aria-label={t("nav.main")}
        className={`fixed inset-y-0 left-0 z-40 w-sidebar flex-col border-r border-border bg-surface md:flex ${
          menuOpen ? "flex animate-drawer-in shadow-lg" : "hidden"
        }`}
      >
        <div className="flex h-16 shrink-0 items-center justify-between pl-3 pr-3">
          {/* The artwork carries its own clear space, so it sits nearly flush. */}
          <Link
            to="/"
            className="flex items-center rounded-md"
            aria-label={t("nav.home")}
          >
            <Logo className="h-12" />
          </Link>
          {menuOpen && (
            <IconButton
              label={t("nav.closeMenu")}
              onClick={() => setMenuOpen(false)}
              className="md:hidden"
              icon={<X aria-hidden="true" className="h-5 w-5" />}
            />
          )}
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-2">
          {visiblePages.map((p) => {
            const Icon = ICONS[p.key];
            return (
              <Link
                key={p.key}
                to={p.path}
                // A nav link opens the section, not whichever tab the current page is on.
                params={{ tab: undefined }}
                className={NAV_ITEM}
              >
                <Icon aria-hidden="true" className={NAV_ICON} />
                {t(p.labelKey)}
              </Link>
            );
          })}
          <div className="mt-auto border-t border-border pt-3">
            <Link
              to="/admin/{-$tab}"
              params={{ tab: undefined }}
              className={NAV_ITEM}
            >
              <Settings aria-hidden="true" className={NAV_ICON} />
              {t("nav.admin")}
            </Link>
          </div>
        </div>

        <SidebarFooter />
      </nav>

      <div className="md:pl-sidebar">
        {/* The only <main> in the app: pages render plain sections inside it. */}
        <main
          id="content"
          tabIndex={-1}
          className="min-h-[calc(100vh-3.5rem)] outline-none md:min-h-screen"
          // While the drawer is open the page behind it is out of reach, as with a dialog.
          {...(menuOpen ? { inert: "" } : {})}
        >
          {children}
        </main>
      </div>
    </div>
  );
}

/** Theme, who is signed in, and the way out: the things every page needs and none owns. */
function SidebarFooter() {
  const { t } = useTranslation();
  const { data } = useSession();
  const logout = useLogout();
  return (
    <div className="flex shrink-0 flex-col gap-3 border-t border-border p-4">
      <ThemeToggle />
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
          variant="ghost"
          size="sm"
          className="-mr-2 text-text-muted hover:text-text"
          icon={<LogOut aria-hidden="true" className="h-4 w-4" />}
          onClick={() => logout.mutate()}
        >
          {t("nav.logout")}
        </Button>
      </div>
    </div>
  );
}
