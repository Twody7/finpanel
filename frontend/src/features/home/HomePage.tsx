import { useTranslation } from "react-i18next";
import { EmptyState } from "@/shared/ui/EmptyState";

export function HomePage() {
  const { t } = useTranslation();
  return (
    <main className="p-6">
      <EmptyState title={t("home.title")} body={t("home.body")} />
    </main>
  );
}
