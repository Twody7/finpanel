import { useTranslation } from "react-i18next";
import { EmptyState } from "@/shared/ui/EmptyState";

export function ComingSoon() {
  const { t } = useTranslation();
  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className="p-6">
      <EmptyState
        titleAs="h1"
        title={t("common.comingSoon")}
        body={t("common.comingSoonBody")}
      />
    </section>
  );
}
