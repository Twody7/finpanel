import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { errorMessage } from "@/shared/api/errorMessage";
import { DialogActions } from "./DialogActions";
import { ConfirmNameField, nameMatches } from "./ConfirmNameField";
import { ImpactBlock, type ImpactState } from "./DeletionImpact";
import {
  forgetsKrakenKey,
  isWallet,
  useAccountDeletion,
  useAccountMutations,
  type Account,
} from "./useAccounts";

type Props = {
  account: Account;
  /** Cancel, or the close button. */
  onClose: () => void;
  /** The account is gone: the host closes whatever sits underneath and moves focus. */
  onDeleted: () => void;
  /** "Archive instead" was chosen and done. */
  onArchived: () => void;
};

/**
 * Deleting an account is permanent and takes its history with it, so the dialog lists exactly
 * what goes (from the server, per module), offers Archive as the way to keep it, and asks for
 * the account's name. Delete stays disabled until the counts have loaded: nobody deletes
 * blind. Mount it only while open, so the count request is made only when it is wanted.
 */
export function DeleteAccountDialog({
  account,
  onClose,
  onDeleted,
  onArchived,
}: Props) {
  const { t } = useTranslation();
  const query = useAccountDeletion(account.id);
  const { deleteAccount, archive } = useAccountMutations();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);

  const name = account.display_name;
  const busy = deleteAccount.isPending || archive.isPending;
  const canDelete = query.isSuccess && nameMatches(typed, name) && !busy;
  const archived = account.archived_at !== null;
  const bank = account.aspsp_name ?? "";
  const stillConnected =
    account.kind !== "manual" && account.connection_status !== "revoked";

  const state: ImpactState = query.isError
    ? {
        status: "error",
        detail: errorMessage(query.error, t),
        onRetry: () => void query.refetch(),
      }
    : query.isSuccess
      ? { status: "ready", lines: query.data.items }
      : { status: "loading" };

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!canDelete) return;
    setError(null);
    try {
      await deleteAccount.mutateAsync({
        id: account.id,
        name,
        confirmName: typed,
      });
    } catch (err) {
      setError(errorMessage(err, t));
      return;
    }
    onDeleted();
  }

  async function archiveInstead() {
    setError(null);
    try {
      await archive.mutateAsync({ id: account.id, name });
    } catch {
      return; // the mutation's own onError toast already says what went wrong
    }
    onArchived();
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={fieldRef}
      title={t("accounts.delete.title", { name })}
    >
      {!archived && (
        <Alert
          tone="info"
          action={
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              loading={archive.isPending}
              onClick={() => void archiveInstead()}
            >
              {t("accounts.delete.archiveInsteadButton")}
            </Button>
          }
        >
          <p className="max-w-prose">
            {t(
              forgetsKrakenKey(account)
                ? "accounts.delete.archiveInsteadKraken"
                : "accounts.delete.archiveInstead",
            )}
          </p>
        </Alert>
      )}

      <form className="flex flex-col gap-5" onSubmit={(e) => void confirm(e)}>
        <ImpactBlock
          state={state}
          intro={t("accounts.delete.intro")}
          nothingElse={t("accounts.delete.nothingElse")}
          loadingLabel={t("accounts.delete.loading")}
        />

        <div className="flex max-w-prose flex-col gap-2 text-sm text-text">
          {/* A crypto wallet has no transactions: nothing leaves Expenses. */}
          <p>
            {!isWallet(account) && <>{t("accounts.delete.consequence")} </>}
            <strong>{t("accounts.delete.irreversible")}</strong>
          </p>
          {stillConnected && bank && (
            <p>{t("accounts.delete.stillConnected", { bank })}</p>
          )}
        </div>

        <ConfirmNameField
          ref={fieldRef}
          name={name}
          value={typed}
          onChange={setTyped}
          disabled={busy}
        />

        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}

        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="danger"
            loading={deleteAccount.isPending}
            disabled={!canDelete}
          >
            {t("accounts.delete.confirm")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
