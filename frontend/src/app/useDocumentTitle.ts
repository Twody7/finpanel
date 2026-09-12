import { useEffect } from "react";
import { useTranslation } from "react-i18next";

/**
 * "Admin — finpanel" rather than "finpanel" on every route: the tab title is how a user
 * with several tabs open finds this one again.
 */
export function useDocumentTitle(page: string | null) {
  const { t } = useTranslation();
  const app = t("app.name");
  useEffect(() => {
    document.title = page ? `${page} — ${app}` : app;
  }, [page, app]);
}
