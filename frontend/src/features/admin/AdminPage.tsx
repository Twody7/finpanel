import { useNavigate, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Tabs, tabId, tabPanelId } from "@/shared/ui/Tabs";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { GeneralTab } from "./tabs/GeneralTab";
import { SecurityTab } from "./tabs/SecurityTab";
import { IntegrationsTab } from "./tabs/IntegrationsTab";
import { CategoriesTab } from "./tabs/CategoriesTab";
import { JobsTab } from "./tabs/JobsTab";
import { AuditTab } from "./tabs/AuditTab";
import { AccountsTab } from "@/features/accounts/AccountsTab";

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

export function AdminPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const active: TabKey = isTabKey(tab) ? tab : "general";
  useDocumentTitle(`${t("admin.title")} · ${t(`admin.tabs.${active}`)}`);

  function changeTab(key: string) {
    void navigate({
      to: "/admin/{-$tab}",
      params: { tab: key === "general" ? undefined : key },
    });
  }

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    // Capped so fields, buttons and tables don't stretch the full width of a wide screen.
    // Deliberately left-aligned, not `mx-auto`-centred: Layout's header spans full width
    // with the logout button hard right, so centring this content would leave it drifting
    // away from both the sidebar and that header.
    <section className="flex w-full max-w-7xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t("admin.title")}</h1>
      <Tabs
        tabs={TAB_KEYS.map((key) => ({ key, label: t(`admin.tabs.${key}`) }))}
        value={active}
        onChange={changeTab}
      />
      <div
        role="tabpanel"
        id={tabPanelId(active)}
        aria-labelledby={tabId(active)}
        // Focusable so that a keyboard user leaving the tab strip lands in the panel, and
        // so a screen reader announces the panel that the arrow keys just switched to.
        tabIndex={0}
        className="outline-none"
      >
        {active === "general" && <GeneralTab />}
        {active === "accounts" && <AccountsTab />}
        {active === "security" && <SecurityTab />}
        {active === "integrations" && <IntegrationsTab />}
        {active === "categories" && <CategoriesTab />}
        {active === "jobs" && <JobsTab />}
        {active === "audit" && <AuditTab />}
      </div>
    </section>
  );
}
