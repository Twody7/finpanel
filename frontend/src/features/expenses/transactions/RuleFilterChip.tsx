import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { ExpensesSearch } from "../search";

/**
 * Says the list is narrowed to one rule's entries, and drops that filter on request. `name`
 * is the rule's name (`ruleName`); `amount`, formatted, tells apart an unnamed rule that
 * shares its text with another.
 */
export function RuleFilterChip({
  name,
  amount,
}: {
  name?: string;
  amount?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (name === undefined) return null;
  return (
    <div>
      <span className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-md bg-surface-subtle py-0.5 pl-2.5 pr-0.5 text-sm text-text ring-1 ring-inset ring-border">
        <span className="truncate">
          {amount
            ? t("expenses.rules.filterChipAmount", { pattern: name, amount })
            : t("expenses.rules.filterChip", { pattern: name })}
        </span>
        <button
          type="button"
          aria-label={t("expenses.rules.clearFilter")}
          title={t("expenses.rules.clearFilter")}
          onClick={() =>
            void navigate({
              to: ".",
              search: (prev: ExpensesSearch) => ({ ...prev, rule: undefined }),
            })
          }
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text transition-colors hover:bg-surface"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </span>
    </div>
  );
}
