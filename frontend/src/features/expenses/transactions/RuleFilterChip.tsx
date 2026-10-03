import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { ExpensesSearch } from "../search";

/** Says the list is narrowed to one rule's entries, and drops that filter on request. */
export function RuleFilterChip({ pattern }: { pattern?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (pattern === undefined) return null;
  return (
    <div className="mb-3">
      <span className="inline-flex items-center gap-1 rounded bg-surface px-2 py-1 text-sm ring-1 ring-inset ring-text-muted/20">
        {t("expenses.rules.filterChip", { pattern })}
        <button
          type="button"
          aria-label={t("expenses.rules.clearFilter")}
          onClick={() =>
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({ ...prev, rule: undefined }),
            })
          }
          className="rounded px-1 text-text-muted hover:text-text"
        >
          <span aria-hidden="true">×</span>
        </button>
      </span>
    </div>
  );
}
