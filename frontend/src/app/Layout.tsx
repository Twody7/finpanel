import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useRouterState } from "@tanstack/react-router";
import { PAGES } from "./navigation";
import { useSession, useLogout } from "@/features/auth/useSession";
import { useSetting } from "@/features/settings/useSettings";
import { Button } from "@/shared/ui/Button";

function readStoredTheme(): "light" | "dark" | null {
  try {
    const v = localStorage.getItem("theme");
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function MonthCyclePlaceholder() {
  const label = new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
  }).format(new Date());
  return <span className="text-sm text-text-muted">{label}</span>;
}

export function Layout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { data } = useSession();
  const logout = useLogout();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    PAGES.map((p) => p.key),
  );
  const visiblePages = PAGES.filter((p) => enabledPages.includes(p.key));
  const [theme, setTheme] = useState<"light" | "dark" | null>(() =>
    readStoredTheme(),
  );

  useEffect(() => {
    if (theme) document.documentElement.setAttribute("data-theme", theme);
    else document.documentElement.removeAttribute("data-theme");
  }, [theme]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem("theme", next);
    } catch {
      /* storage unavailable */
    }
  }

  // Below md the sidebar is a drawer over the content; above it, a permanent column.
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const navLink =
    "rounded px-3 py-2 text-sm hover:bg-surface [&.active]:bg-surface [&.active]:font-medium";

  return (
    <div className="flex min-h-screen">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:text-on-accent"
      >
        {t("nav.skipToContent")}
      </a>
      {menuOpen && (
        <div
          // Clicking away from an open drawer closes it, as Esc does.
          aria-hidden="true"
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
        />
      )}
      <nav
        id="main-nav"
        aria-label={t("nav.main")}
        className={`w-56 flex-col gap-1 border-r border-text-muted/10 bg-surface-muted p-4 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 md:flex ${
          menuOpen ? "flex" : "hidden"
        }`}
      >
        <span className="mb-4 text-lg font-semibold">{t("app.name")}</span>
        {visiblePages.map((p) => (
          <Link key={p.key} to={p.path} className={navLink}>
            {t(p.labelKey)}
          </Link>
        ))}
        <Link to="/admin/{-$tab}" className={navLink}>
          {t("nav.admin")}
        </Link>
      </nav>
      <div className="flex flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-text-muted/10 px-4 py-3 md:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label={t("nav.menu")}
              aria-expanded={menuOpen}
              aria-controls="main-nav"
              onClick={() => setMenuOpen((o) => !o)}
              className="rounded p-1 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 md:hidden"
            >
              <svg
                aria-hidden="true"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <MonthCyclePlaceholder />
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={t("nav.toggleTheme")}
              className="rounded px-2 py-1 text-sm hover:bg-surface-muted"
            >
              {theme === "dark" ? "🌙" : "☀️"}
            </button>
            {data?.user.username && (
              <span className="text-sm text-text-muted">
                {data.user.username}
              </span>
            )}
            <Button variant="ghost" onClick={() => logout.mutate()}>
              {t("nav.logout")}
            </Button>
          </div>
        </header>
        {/* The only <main> in the app: pages render plain sections inside it. */}
        <main id="content" tabIndex={-1} className="flex-1 outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}
