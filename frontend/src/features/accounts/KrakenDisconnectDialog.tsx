import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { ConfirmNameField, nameMatches } from "./ConfirmNameField";
import { ImpactBlock, type ImpactState } from "./DeletionImpact";
import { DialogActions } from "./DialogActions";
import { Choice } from "./DisconnectDialog";
import { useKrakenMutations } from "./kraken";
import { accountDeletionQuery, type Account } from "./useAccounts";

export type KrakenDisconnectKind = "keep" | "delete" | "deleteOnly";

/**
 * Disconnect a Kraken account (`DisconnectDialog`'s structure): one choice and one confirm
 * button. Keep (the default) forgets only the key: the account, its cash and its coins stay,
 * counted at their last units. Delete removes the account and everything on it, after the
 * deletion's impact and the account's name. `deleteOnly` is a disconnected account's Delete:
 * no choice left. Mount it only while open.
 */
export function KrakenDisconnectDialog({
  account,
  mode,
  onClose,
  onDone,
}: {
  account: Account;
  mode: "disconnect" | "deleteOnly";
  onClose: () => void;
  onDone: (kind: KrakenDisconnectKind) => void;
}) {
  const { t } = useTranslation();
  const { disconnect, remove } = useKrakenMutations();
  const [choice, setChoice] = useState<"keep" | "delete">(
    mode === "deleteOnly" ? "delete" : "keep",
  );
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const keepRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const groupName = useId();
  const keepHintId = useId();
  const deleteHintId = useId();

  const name = account.display_name;
  const deleting = choice === "delete";
  const impact = useQuery({
    ...accountDeletionQuery(account.id),
    enabled: deleting,
  });

  useEffect(() => {
    if (deleting && mode === "disconnect") fieldRef.current?.focus();
  }, [deleting, mode]);

  const state: ImpactState = impact.isError
    ? {
        status: "error",
        detail: errorMessage(impact.error, t),
        onRetry: () => void impact.refetch(),
      }
    : impact.isSuccess
      ? { status: "ready", lines: impact.data.items }
      : { status: "loading" };

  const kind: KrakenDisconnectKind =
    mode === "deleteOnly" ? "deleteOnly" : choice;
  const busy = disconnect.isPending || remove.isPending;
  const canConfirm =
    !busy &&
    (!deleting || (state.status === "ready" && nameMatches(typed, name)));

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!canConfirm) return;
    setError(null);
    try {
      if (deleting)
        await remove.mutateAsync({
          id: account.id,
          name,
          confirmName: typed,
          deleteOnly: mode === "deleteOnly",
        });
      else await disconnect.mutateAsync({ id: account.id, name });
    } catch (err) {
      setError(errorMessage(err, t));
      return;
    }
    onDone(kind);
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={mode === "deleteOnly" ? fieldRef : keepRef}
      title={t(
        mode === "deleteOnly"
          ? "accounts.kraken.disconnect.deleteTitle"
          : "accounts.kraken.disconnect.title",
        { name },
      )}
    >
      <form className="flex flex-col gap-5" onSubmit={(e) => void confirm(e)}>
        {mode === "disconnect" && (
          <>
            <p className="max-w-prose text-sm text-text">
              {t("accounts.kraken.disconnect.body")}
            </p>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium text-text">
                {t("accounts.kraken.disconnect.legend")}
              </legend>
              <Choice
                ref={keepRef}
                name={groupName}
                checked={!deleting}
                disabled={busy}
                hintId={keepHintId}
                label={t("accounts.kraken.disconnect.keep")}
                hint={t("accounts.kraken.disconnect.keepHint")}
                onSelect={() => setChoice("keep")}
              />
              <Choice
                name={groupName}
                checked={deleting}
                disabled={busy}
                hintId={deleteHintId}
                label={t("accounts.kraken.disconnect.delete")}
                hint={t("accounts.kraken.disconnect.deleteHint")}
                onSelect={() => setChoice("delete")}
              />
            </fieldset>
          </>
        )}

        {deleting && (
          <div
            className={`flex flex-col gap-4 ${mode === "disconnect" ? "border-t border-border pt-4" : ""}`}
          >
            <ImpactBlock
              state={state}
              intro={t("accounts.delete.intro")}
              nothingElse={t("accounts.delete.nothingElse")}
              loadingLabel={t("accounts.delete.loading")}
            />
            {/* No word on Expenses: a Kraken account has no entries there. */}
            <p className="max-w-prose text-sm text-text">
              <strong>{t("accounts.delete.irreversible")}</strong>
            </p>
            <ConfirmNameField
              ref={fieldRef}
              name={name}
              value={typed}
              onChange={setTyped}
              disabled={busy}
            />
          </div>
        )}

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
            loading={busy}
            disabled={!canConfirm}
          >
            {t(
              kind === "keep"
                ? "accounts.disconnect.confirmKeep"
                : kind === "delete"
                  ? "accounts.disconnect.confirmDelete"
                  : "accounts.kraken.disconnect.confirmDeleteOnly",
            )}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
