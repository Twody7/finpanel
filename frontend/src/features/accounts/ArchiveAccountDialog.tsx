import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import {
  forgetsKrakenKey,
  useAccountMutations,
  type Account,
} from "./useAccounts";

/**
 * Archive's confirmation, wherever it is asked for (an account's ⚙ › Archive, a Kraken line's
 * ⋯ › Archive): what survives, and for a Kraken account still holding a key, that finpanel
 * forgets it. A failure is the archive mutation's toast. Mount it only while open.
 */
export function ArchiveAccountDialog({
  account,
  onCancel,
  onArchived,
}: {
  account: Account;
  onCancel: () => void;
  /** Archived: the host closes what sits underneath and moves focus. */
  onArchived: () => void;
}) {
  const { t } = useTranslation();
  const { archive } = useAccountMutations();
  return (
    <ConfirmDialog
      open
      title={t("accounts.manage.archiveTitle", { name: account.display_name })}
      body={t(
        forgetsKrakenKey(account)
          ? "accounts.manage.archiveWarningKraken"
          : "accounts.manage.archiveWarning",
      )}
      confirmLabel={t("accounts.manage.archiveConfirm")}
      loading={archive.isPending}
      onConfirm={() =>
        archive.mutate(
          { id: account.id, name: account.display_name },
          { onSuccess: onArchived },
        )
      }
      onCancel={onCancel}
    />
  );
}
