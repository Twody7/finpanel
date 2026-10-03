import { useTranslation } from "react-i18next";
import { Archive, ChevronRight, RotateCcw } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useAccountMutations, useArchivedAccounts } from "./useAccounts";

/**
 * A trailing disclosure of archived accounts with a restore path, modelled on
 * `CategoryEditor`'s archived section: archiving without a way back is a one-way door.
 * Deliberately quieter than the cards above it (an outline on the page, no surface fill):
 * it is housekeeping, not something the household reads every visit.
 * Renders nothing once there is nothing archived.
 */
export function ArchivedAccounts() {
  const { t } = useTranslation();
  const query = useArchivedAccounts();
  const { restore } = useAccountMutations();
  // `include_archived=true` returns every account, active ones included, so this filters.
  const archived = (query.data ?? []).filter((a) => a.archived_at !== null);

  if (archived.length === 0) return null;

  return (
    <details className="group rounded-lg border border-border text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-medium text-text transition-colors hover:text-primary sm:px-5 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-text-muted transition-transform group-open:rotate-90"
        />
        <Archive
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-text-muted"
        />
        <span>{t("accounts.archivedCount", { count: archived.length })}</span>
      </summary>
      <div className="border-t border-border">
        <p className="px-4 pt-3 text-xs text-text-muted sm:px-5">
          {t("accounts.archivedHint")}
        </p>
        <ul className="mt-2 divide-y divide-border">
          {archived.map((a) => (
            <li
              key={a.id}
              className="flex items-center justify-between gap-3 px-4 py-2 sm:px-5"
            >
              <span className="min-w-0 truncate text-text-muted">
                {a.display_name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />}
                aria-label={t("accounts.restoreNamed", {
                  name: a.display_name,
                })}
                onClick={() => restore.mutate(a.id)}
              >
                {t("accounts.restore")}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
