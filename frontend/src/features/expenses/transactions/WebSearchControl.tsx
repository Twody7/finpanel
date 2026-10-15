import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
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
  /** 32px in the table; the phone sheet takes md and sizes it to a 44px target. */
  size?: "sm" | "md";
  className?: string;
};

/** The small search before a row's description. Only the cleaned text ever leaves. */
export function WebSearchControl({
  row,
  tabbable,
  onOpenResults,
  size = "sm",
  className = "",
}: Props) {
  const { t } = useTranslation();
  const { engine, engineName, inApp } = useWebSearch();
  if (!row.search_text) return null;
  const icon = (
    <Search
      aria-hidden="true"
      className={size === "md" ? "h-4 w-4" : "h-3.5 w-3.5"}
    />
  );
  if (inApp)
    return (
      <IconButton
        size={size}
        tabIndex={tabbable ? 0 : -1}
        label={t("expenses.search.inApp", { text: row.search_text })}
        icon={icon}
        onKeyDown={ownKeys}
        onClick={() => onOpenResults(row)}
        className={`${ON_SELECTED} ${className}`}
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
      className={`${iconButtonClass(size)} ${ON_SELECTED} ${className}`}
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
