import { useTranslation } from "react-i18next";
import { EmptyState } from "@/shared/ui/EmptyState";

export function HomePage() {
  const { t } = useTranslation();
  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t("nav.home")}</h1>
      <EmptyState title={t("home.title")} body={t("home.body")} />
    </section>
  );
}
