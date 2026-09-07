import { useTranslation } from "react-i18next";
import { EmptyState } from "@/shared/ui/EmptyState";

export function ComingSoon() {
  const { t } = useTranslation();
  return (
    <main className="p-6">
      <EmptyState
        title={t("common.comingSoon")}
        body={t("common.comingSoonBody")}
      />
    </main>
  );
}
