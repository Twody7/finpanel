import { lazy, Suspense, useEffect, useId, useRef } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Clock,
  Landmark,
  Plug,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  type LucideIcon,
} from "lucide-react";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { GeneralTab } from "./tabs/GeneralTab";
import { IntegrationsTab } from "./tabs/IntegrationsTab";
import { CategoriesTab } from "./tabs/CategoriesTab";
import { JobsTab } from "./tabs/JobsTab";
import { AuditTab } from "./tabs/AuditTab";
import { AccountsTab } from "@/features/accounts/AccountsTab";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";

// Security carries the password-strength dictionaries (most of the app's code by weight),
// so it loads only when that section is opened.
const SecurityTab = lazy(() =>
  import("./tabs/SecurityTab").then((m) => ({ default: m.SecurityTab })),
);

const TAB_KEYS = [
  "general",
  "accounts",
  "security",
  "integrations",
  "categories",
  "jobs",
  "audit",
] as const;
type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(v: string | undefined): v is TabKey {
  return !!v && (TAB_KEYS as readonly string[]).includes(v);
}

// What the household itself owns, then the machinery that keeps finpanel running.
const GROUPS: { key: "household" | "system"; tabs: TabKey[] }[] = [
  { key: "household", tabs: ["general", "accounts", "categories"] },
  { key: "system", tabs: ["security", "integrations", "jobs", "audit"] },
];

const ICONS: Record<TabKey, LucideIcon> = {
  general: SlidersHorizontal,
  accounts: Landmark,
  categories: Tags,
  security: ShieldCheck,
  integrations: Plug,
  jobs: Clock,
  audit: ScrollText,
};

// Below xl: an underline strip like shared/ui/Tabs. From xl: a column marked by a 2px primary
// bar and weight, deliberately lighter than the main sidebar's filled item so the two
// selections (Admin there, the section here) don't compete. Never colour alone.
const ITEM_BASE =
  "group flex shrink-0 items-center gap-3 whitespace-nowrap text-sm transition-colors focus-visible:outline-offset-[-2px] " +
  "border-b-2 px-3 pb-2.5 pt-2 " +
  "xl:min-h-10 xl:rounded-r-md xl:border-b-0 xl:border-l-2 xl:py-0";
const ITEM_ACTIVE = "border-primary font-semibold text-text";
const ITEM_IDLE =
  "border-transparent font-medium text-text-muted hover:border-border-strong hover:text-text xl:hover:bg-surface-subtle";

export function AdminPage() {
  const { t } = useTranslation();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const active: TabKey = isTabKey(tab) ? tab : "general";
  useDocumentTitle(`${t("admin.title")} · ${t(`admin.tabs.${active}`)}`);
  const groupId = useId();
  const stripRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLAnchorElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const mounted = useRef(false);

  useEffect(() => {
    // Below xl the strip scrolls sideways; on a phone "Audit" starts off-screen, so bring the
    // current item into view. Scrolling the strip itself (not scrollIntoView) leaves the
    // page's own vertical position alone.
    const strip = stripRef.current;
    const item = activeRef.current;
    if (strip && item && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft =
        item.offsetLeft - (strip.clientWidth - item.offsetWidth) / 2;
    }
    // A keyboard user who just picked a section lands in it, as a page load would put
    // them; never on first render, where focus belongs to the page.
    if (mounted.current && strip?.contains(document.activeElement)) {
      panelRef.current?.focus();
    }
    mounted.current = true;
  }, [active]);

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className={PAGE}>
      <PageHeader title={t("admin.title")} />
      <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:gap-8">
        {/* Each section is its own URL, so this is navigation (links, aria-current), not an
            ARIA tab strip with arrow-key roving. */}
        <nav
          aria-label={t("admin.nav.label")}
          className="xl:sticky xl:top-8 xl:w-[200px] xl:shrink-0"
        >
          <div
            ref={stripRef}
            // The strip's rule is an inset shadow, not a border: the items' 2px bar then paints
            // over it without a negative margin, which in a scroller adds 1px of vertical scroll.
            // `relative` makes it the items' offsetParent, which the scroll above measures in.
            className="relative flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_rgb(var(--border))] xl:flex-col xl:gap-5 xl:overflow-visible xl:shadow-none"
          >
            {GROUPS.map((g) => (
              <div key={g.key} className="flex shrink-0 xl:flex-col xl:gap-1">
                {/* The group names only make sense in the column; the strip runs on. They
                    still name each list for a screen reader at every width. */}
                <span
                  id={`${groupId}-${g.key}`}
                  className="hidden px-3 pb-1 text-xs text-text-muted xl:block"
                >
                  {t(`admin.nav.${g.key}`)}
                </span>
                <ul
                  aria-labelledby={`${groupId}-${g.key}`}
                  className="flex gap-1 xl:flex-col"
                >
                  {g.tabs.map((key) => {
                    const Icon = ICONS[key];
                    const current = key === active;
                    return (
                      <li key={key} className="flex">
                        <Link
                          ref={current ? activeRef : undefined}
                          to="/admin/{-$tab}"
                          params={{ tab: key === "general" ? undefined : key }}
                          // Exact, or "/admin" would count as current on every section.
                          activeOptions={{ exact: true, includeSearch: false }}
                          aria-current={current ? "page" : undefined}
                          className={`${ITEM_BASE} w-full ${current ? ITEM_ACTIVE : ITEM_IDLE}`}
                        >
                          <Icon
                            aria-hidden="true"
                            className={`hidden h-[18px] w-[18px] shrink-0 transition-colors xl:block ${
                              current
                                ? "text-primary"
                                : "text-text-muted group-hover:text-text"
                            }`}
                          />
                          {t(`admin.tabs.${key}`)}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </nav>
        <section
          ref={panelRef}
          aria-label={t(`admin.tabs.${active}`)}
          // Focused after a section is picked from the nav (see above), so it is a target
          // for script only: -1 keeps it out of the Tab order and the ring off.
          tabIndex={-1}
          className="min-w-0 flex-1 outline-none"
        >
          {active === "general" && <GeneralTab />}
          {active === "accounts" && <AccountsTab />}
          {active === "security" && (
            <Suspense fallback={<TableSkeleton rows={6} />}>
              <SecurityTab />
            </Suspense>
          )}
          {active === "integrations" && <IntegrationsTab />}
          {active === "categories" && <CategoriesTab />}
          {active === "jobs" && <JobsTab />}
          {active === "audit" && <AuditTab />}
        </section>
      </div>
    </section>
  );
}
