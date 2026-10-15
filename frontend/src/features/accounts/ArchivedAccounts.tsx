import { useTranslation } from "react-i18next";
import { useRef, useState } from "react";
import { Archive, ChevronRight, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import { focusAccountsHeading } from "./focus";
import {
  useAccountMutations,
  useArchivedAccounts,
  type Account,
} from "./useAccounts";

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
  const [deleting, setDeleting] = useState<Account | null>(null);
  const summaryRef = useRef<HTMLElement>(null);
  // `include_archived=true` returns every account, active ones included, so this filters.
  const archived = (query.data ?? []).filter((a) => a.archived_at !== null);

  // After a delete the row that held focus is gone: back to this disclosure while it still
  // renders, else to the section heading.
  // `leftRef` is read after the delete has refreshed the list, so it is the count that is left.
  const leftRef = useRef(0);
  leftRef.current = archived.length;
  function afterDelete() {
    setDeleting(null);
    if (leftRef.current > 0) setTimeout(() => summaryRef.current?.focus(), 0);
    else focusAccountsHeading();
  }

  if (archived.length === 0 && !deleting) return null;

  return (
    <>
      <details className="group rounded-lg border border-border text-sm">
        <summary
          ref={summaryRef}
          className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-medium text-text transition-colors hover:text-primary sm:px-5 [&::-webkit-details-marker]:hidden"
        >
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
                <div className="flex shrink-0 items-center gap-1">
                  {/* Delete goes before Restore, which every row has and so keeps the outer slot. */}
                  <IconButton
                    size="sm"
                    label={t("accounts.deleteNamed", { name: a.display_name })}
                    icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                    onClick={() => setDeleting(a)}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />}
                    aria-label={t("accounts.restoreNamed", {
                      name: a.display_name,
                    })}
                    onClick={() => restore.mutate(a.id)}
                  >
                    {t("accounts.restore")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </details>
      {deleting && (
        <DeleteAccountDialog
          account={deleting}
          onClose={() => setDeleting(null)}
          onArchived={() => setDeleting(null)}
          onDeleted={afterDelete}
        />
      )}
    </>
  );
}
