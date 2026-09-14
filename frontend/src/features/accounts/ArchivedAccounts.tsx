import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { useAccountMutations, useArchivedAccounts } from "./useAccounts";

/**
 * A trailing disclosure of archived accounts with a restore path, modelled on
 * `CategoryEditor`'s archived section: archiving without a way back is a one-way door.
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
    <details className="rounded border border-text-muted/20 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("accounts.archivedCount", { count: archived.length })}
      </summary>
      <p className="mt-2 text-text-muted">{t("accounts.archivedHint")}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {archived.map((a) => (
          <li key={a.id} className="flex items-center gap-2">
            <span className="flex-1">{a.display_name}</span>
            <Button
              type="button"
              variant="ghost"
              aria-label={t("accounts.restoreNamed", { name: a.display_name })}
              onClick={() => restore.mutate(a.id)}
            >
              {t("accounts.restore")}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
