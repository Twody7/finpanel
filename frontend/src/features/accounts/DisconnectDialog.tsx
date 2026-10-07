import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueries } from "@tanstack/react-query";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { errorMessage } from "@/shared/api/errorMessage";
import { ConfirmNameField, nameMatches } from "./ConfirmNameField";
import {
  ImpactBlock,
  type ImpactLine,
  type ImpactState,
} from "./DeletionImpact";
import {
  accountDeletionQuery,
  useArchivedAccounts,
  useConnectionMutations,
  type Account,
  type Connection,
} from "./useAccounts";

export type DisconnectKind = "keep" | "delete" | "deleteOnly";

type Props = {
  connection: Connection;
  /** The connection's active accounts; its archived ones are added from the archived list. */
  accounts: Account[];
  /** `deleteOnly` is for a connection that is already disconnected: no choice to make. */
  mode: "disconnect" | "deleteOnly";
  onClose: () => void;
  onDone: (kind: DisconnectKind) => void;
};

/**
 * One choice and one confirm button, never two irreversible buttons a mis-click apart. Keep is
 * the default; Delete reveals the exact impact across every account of the bank (archived ones
 * too) and asks for the bank's name. Mount it only while open.
 */
export function DisconnectDialog({
  connection,
  accounts,
  mode,
  onClose,
  onDone,
}: Props) {
  const { t, i18n } = useTranslation();
  const { disconnect } = useConnectionMutations();
  const archivedQuery = useArchivedAccounts();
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

  const bank = connection.aspsp_name;
  // `include_archived=true` returns every account, so this holds the archived ones as well;
  // until it has loaded the active accounts are all there is to count.
  const mine = (archivedQuery.data ?? accounts).filter(
    (a) => a.connection_id === connection.id,
  );
  const deleting = choice === "delete";

  const impacts = useQueries({
    queries: mine.map((a) => ({
      ...accountDeletionQuery(a.id),
      enabled: deleting,
    })),
  });

  useEffect(() => {
    if (deleting) fieldRef.current?.focus();
  }, [deleting]);

  // The impact must cover archived accounts too, so the list of accounts has to be the full
  // one before Delete can be confirmed: active accounts alone would under-report it.
  const failed = impacts.find((q) => q.isError);
  const state: ImpactState = archivedQuery.isError
    ? {
        status: "error",
        detail: errorMessage(archivedQuery.error, t),
        onRetry: () => void archivedQuery.refetch(),
      }
    : !archivedQuery.isSuccess
      ? { status: "loading" }
      : failed
        ? {
            status: "error",
            detail: errorMessage(failed.error, t),
            onRetry: () =>
              impacts.filter((q) => q.isError).forEach((q) => void q.refetch()),
          }
        : impacts.every((q) => q.isSuccess)
          ? {
              status: "ready",
              lines: sumImpact(
                mine,
                impacts.map((q) => q.data),
              ),
            }
          : { status: "loading" };

  const kind: DisconnectKind = mode === "deleteOnly" ? "deleteOnly" : choice;
  const busy = disconnect.isPending;
  const canConfirm =
    !busy &&
    (!deleting || (state.status === "ready" && nameMatches(typed, bank)));

  const names = new Intl.ListFormat(i18n.language, {
    type: "conjunction",
  }).format(
    mine.map((a) =>
      a.archived_at
        ? t("accounts.disconnect.archivedSuffix", { name: a.display_name })
        : a.display_name,
    ),
  );

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!canConfirm) return;
    setError(null);
    try {
      await disconnect.mutateAsync({
        id: connection.id,
        bank,
        kind,
        count: mine.length,
        deleteAccounts: deleting,
        confirmName: deleting ? typed : undefined,
      });
    } catch (err) {
      setError(errorMessage(err, t));
      return;
    }
    onDone(kind);
  }

  const confirmLabel = t(
    kind === "keep"
      ? "accounts.disconnect.confirmKeep"
      : kind === "delete"
        ? "accounts.disconnect.confirmDelete"
        : "accounts.disconnect.confirmDeleteOnly",
  );

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={mode === "deleteOnly" ? fieldRef : keepRef}
      title={t(
        mode === "deleteOnly"
          ? "accounts.disconnect.deleteTitle"
          : "accounts.disconnect.title",
        { bank },
      )}
    >
      <form className="flex flex-col gap-5" onSubmit={(e) => void confirm(e)}>
        {mode === "disconnect" && (
          <>
            <p className="max-w-prose text-sm text-text">
              {t("accounts.disconnect.body", { bank })}
            </p>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium text-text">
                {t("accounts.disconnect.legend", { count: mine.length })}
              </legend>
              <Choice
                ref={keepRef}
                name={groupName}
                checked={!deleting}
                disabled={busy}
                hintId={keepHintId}
                label={t("accounts.disconnect.keep")}
                hint={t("accounts.disconnect.keepHint")}
                onSelect={() => setChoice("keep")}
              />
              <Choice
                name={groupName}
                checked={deleting}
                disabled={busy}
                hintId={deleteHintId}
                label={t("accounts.disconnect.delete")}
                hint={t("accounts.disconnect.deleteHint")}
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
              intro={t("accounts.disconnect.deleteIntro", { names })}
              nothingElse={t("accounts.delete.nothingElsePlural")}
              loadingLabel={t("accounts.delete.loadingPlural")}
              loadErrorKey="accounts.delete.loadError"
            />
            <p className="max-w-prose text-sm text-text">
              {t("accounts.delete.consequencePlural")}{" "}
              <strong>{t("accounts.delete.irreversible")}</strong>
            </p>
            <ConfirmNameField
              ref={fieldRef}
              name={bank}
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

        <div className="flex flex-wrap justify-end gap-2">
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
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Sums the counts per key across accounts. The Monthly plan role is not a count to add up (an
 * account either has it or not), so it is listed once per account that has one, by name.
 */
function sumImpact(
  accounts: Account[],
  results: ({ items: { key: string; count: number }[] } | undefined)[],
): ImpactLine[] {
  const totals = new Map<string, number>();
  const roles: ImpactLine[] = [];
  results.forEach((r, i) => {
    for (const item of r?.items ?? []) {
      if (item.key === "plan_role") {
        if (item.count > 0) {
          roles.push({
            key: item.key,
            count: item.count,
            name: accounts[i]?.display_name,
          });
        }
      } else {
        totals.set(item.key, (totals.get(item.key) ?? 0) + item.count);
      }
    }
  });
  return [...[...totals].map(([key, count]) => ({ key, count })), ...roles];
}

/**
 * One radio option as a whole click target. The checked one carries an inset bar as well as
 * the border colour, so the choice is not colour alone.
 */
const Choice = forwardRef<
  HTMLInputElement,
  {
    name: string;
    checked: boolean;
    disabled: boolean;
    hintId: string;
    label: string;
    hint: string;
    onSelect: () => void;
  }
>(function Choice(
  { name, checked, disabled, hintId, label, hint, onSelect },
  ref,
) {
  return (
    <label
      className={`relative flex cursor-pointer items-start gap-3 rounded-md border p-3 ${
        checked ? "border-primary bg-surface-subtle" : "border-border"
      }`}
    >
      {checked && (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 left-0 w-1 rounded-r bg-primary"
        />
      )}
      <input
        ref={ref}
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={onSelect}
        className="mt-1 h-4 w-4 shrink-0 accent-primary"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-text">{label}</span>
        <span id={hintId} className="text-xs text-text-muted">
          {hint}
        </span>
      </span>
    </label>
  );
});
