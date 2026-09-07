import { useTranslation } from "react-i18next";

/** Placeholder for Task 12, which replaces this with the real setup wizard. */
export function SetupWizard() {
  const { t } = useTranslation();
  return (
    <main className="p-6">
      <h1 className="text-xl font-semibold">{t("setup.title")}</h1>
    </main>
  );
}
