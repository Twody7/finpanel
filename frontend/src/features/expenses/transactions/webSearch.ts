import { useTranslation } from "react-i18next";
import { useSettingsSchema } from "@/features/settings/useSettings";
import type { Txn } from "../api";
import type { MenuItem } from "./RowMenu";

/** The engines `expenses.search_engine` offers; each takes the text URL-encoded at the end.
 *  Their names are the setting's choice labels, `settings.choices.search.<engine>`. */
export const SEARCH_ENGINES = {
  google: { url: "https://www.google.com/search?q=" },
  duckduckgo: { url: "https://duckduckgo.com/?q=" },
  bing: { url: "https://www.bing.com/search?q=" },
} as const;
export type SearchEngine = keyof typeof SEARCH_ENGINES;

const isEngine = (v: unknown): v is SearchEngine =>
  typeof v === "string" &&
  Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, v);

export const searchUrl = (engine: SearchEngine, text: string) =>
  SEARCH_ENGINES[engine].url + encodeURIComponent(text);

/** The household's engine (Google until one is chosen, and while the settings load), its
 *  display name, and whether a Brave key is set, in which case results open inside finpanel. */
export function useWebSearch(): {
  engine: SearchEngine;
  engineName: string;
  inApp: boolean;
} {
  const { t } = useTranslation();
  // Every row asks; one read a minute is plenty for a setting that rarely changes.
  const { data } = useSettingsSchema({ staleTime: 60_000 });
  const chosen = data?.find((s) => s.key === "expenses.search_engine")?.value;
  const brave = data?.find((s) => s.key === "search.brave_api_key");
  const engine = isEngine(chosen) ? chosen : "google";
  return {
    engine,
    engineName: t(`settings.choices.search.${engine}`),
    inApp: !!brave?.is_set,
  };
}

/** The row menu's search item: always there for keyboard users, and the only way to search
 *  where the Description cell is too narrow to show the icon. None without text to search. */
export function useSearchMenuItem(
  row: Txn,
  onSearch: ((row: Txn) => void) | undefined,
): MenuItem | null {
  const { t } = useTranslation();
  const { engine, engineName, inApp } = useWebSearch();
  if (!row.search_text || !onSearch) return null;
  if (inApp)
    return {
      label: t("expenses.search.menuInApp"),
      onSelect: () => onSearch(row),
    };
  return {
    label: t("expenses.search.menu", { engine: engineName }),
    // Inside the click, so no popup blocker stops it.
    onSelect: () =>
      void window.open(
        searchUrl(engine, row.search_text),
        "_blank",
        "noopener,noreferrer",
      ),
  };
}
