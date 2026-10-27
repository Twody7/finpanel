import { useEffect } from "react";
import { useTranslation } from "react-i18next";

/**
 * "Admin — finpanel" rather than "finpanel" on every route: the tab title is how a user
 * with several tabs open finds this one again. `null` gives just "finpanel"; `undefined`
 * leaves the title alone, and setting it again later (a real page) takes it back.
 */
export function useDocumentTitle(page: string | null | undefined) {
  const { t } = useTranslation();
  const app = t("app.name");
  useEffect(() => {
    // undefined: something else owns the title for now (SessionUnavailable over setup).
    if (page === undefined) return;
    document.title = page ? `${page} — ${app}` : app;
  }, [page, app]);
}
