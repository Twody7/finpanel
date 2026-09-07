import { useTranslation } from "react-i18next";

/** Placeholder for Task 13, which replaces this with the real admin page. */
export function AdminPage() {
  const { t } = useTranslation();
  return (
    <main className="p-6">
      <h1 className="text-xl font-semibold">{t("admin.title")}</h1>
    </main>
  );
}
