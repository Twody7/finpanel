import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Search } from "lucide-react";
import { Button, buttonClass } from "@/shared/ui/Button";
import { IconButton, iconButtonClass } from "@/shared/ui/IconButton";
import type { Txn } from "../api";
import { searchUrl, useWebSearch } from "./webSearch";

// The grid answers ↵ and Space for the row (open the picker, select it); on this control
// they are the control's own.
const ownKeys = (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
};

// A link has no Space action: left alone, Space scrolls the page.
const linkKeys = (e: KeyboardEvent) => {
  ownKeys(e);
  if (e.key === " ") e.preventDefault();
};

// Muted at rest; on a selected row (the primary tint) muted falls short, so it takes the body
// colour. The row's own aria-selected decides, so the control needs no extra prop.
const ON_SELECTED = "[[aria-selected=true]_&]:text-text";

type Props = {
  row: Txn;
  /** Tabbable only on the active row, like the picker and the menu. */
  tabbable: boolean;
  /** A Brave key is set: show this row's results inside finpanel. */
  onOpenResults: (row: Txn) => void;
};

/** The small search at the end of a row's description. Only the cleaned text ever leaves. */
export function WebSearchControl({ row, tabbable, onOpenResults }: Props) {
  const { t } = useTranslation();
  const { engine, engineName, inApp } = useWebSearch();
  if (!row.search_text) return null;
  const icon = <Search aria-hidden="true" className="h-3.5 w-3.5" />;
  if (inApp)
    return (
      <IconButton
        size="sm"
        tabIndex={tabbable ? 0 : -1}
        label={t("expenses.search.inApp", { text: row.search_text })}
        icon={icon}
        onKeyDown={ownKeys}
        onClick={() => onOpenResults(row)}
        className={ON_SELECTED}
      />
    );
  const label = t("expenses.search.open", {
    text: row.search_text,
    engine: engineName,
  });
  return (
    <a
      href={searchUrl(engine, row.search_text)}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={tabbable ? 0 : -1}
      aria-label={label}
      title={label}
      onKeyDown={linkKeys}
      className={`${iconButtonClass("sm")} ${ON_SELECTED}`}
    >
      {icon}
    </a>
  );
}

/** Said after a link's text: it opens a new tab. The space sits outside the sr-only span, or
 *  the accessible name runs the two together. */
export function NewTab() {
  const { t } = useTranslation();
  return (
    <>
      {" "}
      <span className="sr-only">{t("common.newTab")}</span>
    </>
  );
}

/** The phone sheet's full-width version of the same action. */
export function WebSearchSheetAction({
  row,
  onOpenResults,
  className = "",
}: Pick<Props, "row" | "onOpenResults"> & {
  /** Its place in the sheet's layout. */
  className?: string;
}) {
  const { t } = useTranslation();
  const { engine, engineName, inApp } = useWebSearch();
  if (!row.search_text) return null;
  const icon = <Search aria-hidden="true" className="h-4 w-4" />;
  if (inApp)
    return (
      <Button
        variant="secondary"
        icon={icon}
        className={`w-full ${className}`}
        onClick={() => onOpenResults(row)}
      >
        {t("expenses.search.menuInApp")}
      </Button>
    );
  return (
    <a
      href={searchUrl(engine, row.search_text)}
      target="_blank"
      rel="noopener noreferrer"
      className={`${buttonClass("secondary")} w-full ${className}`}
    >
      {icon}
      {t("expenses.search.menu", { engine: engineName })}
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
      <NewTab />
    </a>
  );
}
