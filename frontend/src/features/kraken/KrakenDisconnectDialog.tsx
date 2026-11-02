import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  ConfirmNameField,
  nameMatches,
} from "@/features/accounts/ConfirmNameField";
import {
  ImpactBlock,
  type ImpactState,
} from "@/features/accounts/DeletionImpact";
import { DialogActions } from "@/features/accounts/DialogActions";
import { Choice } from "@/features/accounts/DisconnectDialog";
import {
  accountDeletionQuery,
  type Account,
} from "@/features/accounts/useAccounts";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { useKrakenMutations } from "./kraken";

export type KrakenDisconnectKind = "keep" | "delete";

/**
 * Disconnect a Kraken key, with the one choice a bank's Disconnect offers too
 * (`DisconnectDialog`'s structure): Keep (the default) forgets only the key, and the account,
 * its cash and its coins stay, counted at their last units; Delete removes the account and
 * everything on it (its key with it), after the deletion's impact and the account's name, as
 * `DeleteAccountDialog` asks. Cancel on the left, the danger primary on the right. Mount it
 * only while open.
 */
export function KrakenDisconnectDialog({
  account,
  onClose,
  onDone,
}: {
  account: Account;
  onClose: () => void;
  onDone: (kind: KrakenDisconnectKind) => void;
}) {
  const { t } = useTranslation();
  const { disconnect, remove } = useKrakenMutations();
  const [choice, setChoice] = useState<KrakenDisconnectKind>("keep");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const keepRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const groupName = useId();
  const legendId = useId();
  const keepHintId = useId();
  const deleteHintId = useId();

  const name = account.display_name;
  const deleting = choice === "delete";
  // Asked for only once Delete is chosen: counts read earlier may not be true by then.
  const impact = useQuery({
    ...accountDeletionQuery(account.id),
    enabled: deleting,
  });

  useEffect(() => {
    if (deleting) fieldRef.current?.focus();
  }, [deleting]);

  const state: ImpactState = impact.isError
    ? {
        status: "error",
        detail: errorMessage(impact.error, t),
        onRetry: () => void impact.refetch(),
      }
    : impact.isSuccess
      ? { status: "ready", lines: impact.data.items }
      : { status: "loading" };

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
        await remove.mutateAsync({ id: account.id, name, confirmName: typed });
      else await disconnect.mutateAsync({ id: account.id, name });
    } catch (err) {
      setError(errorMessage(err, t));
      return;
    }
    onDone(choice);
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={keepRef}
      title={t("accounts.kraken.disconnect.title", { name })}
    >
      <form className="flex flex-col gap-5" onSubmit={(e) => void confirm(e)}>
        <p className="max-w-prose text-sm text-text">
          {t("accounts.kraken.disconnect.body")}
        </p>
        <div
          role="radiogroup"
          aria-labelledby={legendId}
          className="flex flex-col gap-2"
        >
          <p id={legendId} className="mb-2 text-sm font-medium text-text">
            {t("accounts.kraken.disconnect.legend")}
          </p>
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
        </div>

        {deleting && (
          <div className="flex flex-col gap-4 border-t border-border pt-4">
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
          {/* Cancel on the left, the primary on the right (the owner's rule). */}
          <Button
            type="button"
            variant="secondary"
            className="mr-auto"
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
              deleting
                ? "accounts.disconnect.confirmDelete"
                : "accounts.kraken.disconnect.confirm",
            )}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
