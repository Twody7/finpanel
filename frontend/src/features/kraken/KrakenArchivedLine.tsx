import { useTranslation } from "react-i18next";
import { RotateCcw, Trash2, Unplug } from "lucide-react";
import type { Account } from "@/features/accounts/useAccounts";
import { ActionMenu, type ActionMenuItem } from "@/shared/ui/ActionMenu";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";

/** The Archived section's summary: where focus goes once a deleted line had none after it. */
export const KRAKEN_ARCHIVED_ID = "kraken-archived";
/** An archived line's name: where focus lands once the line before it was deleted. */
export const archivedLineNameId = (accountId: string) =>
  `kraken-archived-${accountId}-name`;
/** An archived line's ⋯ button (Disconnect, Delete): where a cancelled dialog returns. */
export const archivedLineInnerId = (accountId: string) =>
  `kraken-archived-${accountId}-inner`;

/**
 * One archived Kraken account in the Kraken card's Archived section, built like a key's line
 * (`KrakenKeyLine`): its name, that it is archived and syncs no more, and the same two fixed
 * slots: Restore, which brings it back among the keys, then the ⋯ menu outermost: Disconnect
 * while it still holds a key (archived before archiving forgot keys, or a key put on it since),
 * then Delete (the account's own delete). While a key form is open its buttons wait
 * (`disabled`), as the key lines' do, so a mis-click can't drop a pasted private key.
 */
export function KrakenArchivedLine({
  account,
  disabled,
  restoring,
  onDelete,
  onDisconnect,
  onRestore,
}: {
  account: Account;
  /** A key form is open. */
  disabled: boolean;
  /** Its Restore is on its way. */
  restoring: boolean;
  onDelete: () => void;
  onDisconnect: () => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const name = account.display_name;
  const keyed = account.connection_status !== "revoked";

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 [@container(min-width:30rem)]:flex-row [@container(min-width:30rem)]:items-start [@container(min-width:30rem)]:justify-between [@container(min-width:30rem)]:gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <p
          id={archivedLineNameId(account.id)}
          tabIndex={-1}
          className="break-words font-medium text-text"
        >
          {name}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge>{t("accounts.kraken.card.archivedBadge")}</Badge>
          <span className="text-xs text-text-muted">
            {t("accounts.kraken.card.notSyncing")}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />}
          aria-label={t("accounts.restoreNamed", { name })}
          disabled={disabled}
          loading={restoring}
          onClick={onRestore}
        >
          {t("accounts.restore")}
        </Button>
        <ActionMenu
          triggerId={archivedLineInnerId(account.id)}
          label={t("accounts.kraken.moreNamed", { name })}
          disabled={disabled}
          items={
            [
              ...(keyed
                ? [
                    {
                      label: t("accounts.connection.disconnect"),
                      icon: <Unplug aria-hidden="true" className="h-4 w-4" />,
                      onSelect: onDisconnect,
                    },
                  ]
                : []),
              {
                label: t("accounts.kraken.deleteAccount"),
                icon: <Trash2 aria-hidden="true" className="h-4 w-4" />,
                onSelect: onDelete,
                danger: true,
                separatorBefore: true,
              },
            ] satisfies ActionMenuItem[]
          }
        />
      </div>
    </li>
  );
}
