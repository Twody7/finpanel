import { lazy, Suspense, useEffect, useId, useRef } from "react";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  CalendarCheck,
  CalendarClock,
  DatabaseBackup,
  Landmark,
  Layers,
  Plug,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  type LucideIcon,
} from "lucide-react";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import "./tour";
import { GeneralTab } from "./tabs/GeneralTab";
import { IntegrationsTab } from "./tabs/IntegrationsTab";
import { CategoriesTab } from "./tabs/CategoriesTab";
import { JobsTab } from "./tabs/JobsTab";
import { AuditTab } from "./tabs/AuditTab";
import { AccountsTab } from "@/features/accounts/AccountsTab";
import { PlanTab } from "@/features/plan/PlanTab";
import { BackupsTab } from "@/features/backup/BackupsTab";
import { TrackersTab } from "@/features/trackers/admin/TrackersTab";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";

// Security carries the password-strength dictionaries (most of the app's code by weight),
// so it loads only when that section is opened.
const SecurityTab = lazy(() =>
  import("./tabs/SecurityTab").then((m) => ({ default: m.SecurityTab })),
);

const TAB_KEYS = [
  "general",
  "accounts",
  "plan",
  "security",
  "backups",
  "integrations",
  "categories",
  "trackers",
  "jobs",
  "audit",
] as const;
type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(v: string | undefined): v is TabKey {
  return !!v && (TAB_KEYS as readonly string[]).includes(v);
}

// What the household itself owns, then the machinery that keeps finpanel running.
const GROUPS: { key: "household" | "system"; tabs: TabKey[] }[] = [
  {
    key: "household",
    tabs: ["general", "accounts", "plan", "categories", "trackers"],
  },
  {
    key: "system",
    tabs: ["security", "backups", "integrations", "jobs", "audit"],
  },
];

const ICONS: Record<TabKey, LucideIcon> = {
  general: SlidersHorizontal,
  accounts: Landmark,
  plan: CalendarCheck,
  categories: Tags,
  trackers: Layers,
  security: ShieldCheck,
  backups: DatabaseBackup,
  integrations: Plug,
  jobs: CalendarClock,
  audit: ScrollText,
};

// An underline strip like shared/ui/Tabs at every width: a side column took width from every
// section and made the page's frame look narrower than the rest of the app. The current
// section is marked by a 2px primary bar and weight as well as colour: blue, as the menu's
// selected item.
const ITEM_BASE =
  "group flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 pb-2.5 pt-2 text-sm transition-colors focus-visible:outline-offset-[-2px]";
const ITEM_ACTIVE = "border-primary font-semibold text-primary-subtle-text";
const ITEM_IDLE =
  "border-transparent font-medium text-text-muted hover:border-border-strong hover:text-text";

export function AdminPage() {
  const { t } = useTranslation();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const { category: linkedCategory } = useSearch({ strict: false }) as {
    category?: string;
  };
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
      <PageHeader title={t("admin.title")} actions={<ShowMeAround />} />
      <div className="flex flex-col gap-6 ">
        {/* Each section is its own URL, so this is navigation (links, aria-current), not an
            ARIA tab strip with arrow-key roving. */}
        <nav aria-label={t("admin.nav.label")} className=" ">
          <div
            ref={stripRef}
            // The strip's rule is an inset shadow, not a border: the items' 2px bar then paints
            // over it without a negative margin, which in a scroller adds 1px of vertical scroll.
            // `relative` makes it the items' offsetParent, which the scroll above measures in.
            className="relative flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_rgb(var(--border))] "
          >
            {GROUPS.map((g) => (
              <div
                key={g.key}
                className="flex shrink-0 "
                data-tour={`admin.${g.key}`}
              >
                {/* The group names only make sense in the column; the strip runs on. They
                    still name each list for a screen reader at every width. */}
                <span
                  id={`${groupId}-${g.key}`}
                  className="hidden px-3 pb-1 text-xs text-text-muted "
                >
                  {t(`admin.nav.${g.key}`)}
                </span>
                <ul
                  aria-labelledby={`${groupId}-${g.key}`}
                  className="flex gap-1 "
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
                          data-tour={
                            key === "accounts" || key === "categories"
                              ? `admin.${key}`
                              : undefined
                          }
                          className={`${ITEM_BASE} w-full ${current ? ITEM_ACTIVE : ITEM_IDLE}`}
                        >
                          {/* As on the Expenses tabs: the label's colour, 14px. */}
                          <Icon
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0"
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
          {active === "plan" && <PlanTab />}
          {active === "security" && (
            <Suspense fallback={<TableSkeleton rows={6} />}>
              <SecurityTab />
            </Suspense>
          )}
          {active === "backups" && <BackupsTab />}
          {active === "integrations" && <IntegrationsTab />}
          {active === "categories" && (
            <CategoriesTab linkedId={linkedCategory} />
          )}
          {active === "trackers" && <TrackersTab />}
          {active === "jobs" && <JobsTab />}
          {active === "audit" && <AuditTab />}
        </section>
      </div>
    </section>
  );
}
