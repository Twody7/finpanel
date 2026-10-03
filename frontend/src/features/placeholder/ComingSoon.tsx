import { useTranslation } from "react-i18next";
import { useRouterState } from "@tanstack/react-router";
import { ArrowLeftRight, CalendarClock, TrendingUp } from "lucide-react";
import { PAGES } from "@/app/navigation";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";

// The section's own nav icon, so the placeholder reads as that page and not a generic one.
const ICONS: Partial<Record<(typeof PAGES)[number]["key"], typeof TrendingUp>> =
  {
    transfers: ArrowLeftRight,
    investments: TrendingUp,
  };

/** A section that is planned but not built yet (Transfers, Investments): its name, and a
 *  plain statement that nothing is here yet. No sample figures. */
export function ComingSoon() {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const page = PAGES.find((p) => p.path === pathname);
  const Icon = (page && ICONS[page.key]) ?? CalendarClock;
  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className={PAGE}>
      {page ? (
        <>
          <PageHeader title={t(page.labelKey)} />
          <EmptyState
            icon={<Icon />}
            title={t("common.comingSoon")}
            body={t("common.comingSoonBody")}
          />
        </>
      ) : (
        <EmptyState
          titleAs="h1"
          icon={<Icon />}
          title={t("common.comingSoon")}
          body={t("common.comingSoonBody")}
        />
      )}
    </section>
  );
}
