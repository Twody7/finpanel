import { useEffect, useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import type { Account } from "@/features/accounts/useAccounts";
import type { Tracker } from "../api";

function Actions({
  confirm,
  loading,
  onCancel,
  onConfirm,
}: {
  confirm: string;
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onCancel}>
        {t("common.cancel")}
      </Button>
      <Button type="button" loading={loading} onClick={onConfirm}>
        {confirm}
      </Button>
    </div>
  );
}

/** What giving an account to the tracker changes, before it does. Nothing is destroyed, so
 *  the confirm isn't red; clearing categories has no Undo, so its line is the warning. */
export function AddAccountDialog({
  tracker,
  account,
  toClear,
  loading,
  error,
  onConfirm,
  onCancel,
}: {
  tracker: Tracker;
  /** Open while set. */
  account: Account | null;
  /** Its entries in a category outside this tracker, which lose it. */
  toClear: number;
  loading: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const name = tracker.name;
  return (
    <Dialog
      open={!!account}
      onClose={onCancel}
      size="md"
      closeDisabled={loading}
      title={t("trackers.accounts.addTitle", {
        account: account?.display_name ?? "",
        name,
      })}
    >
      {account && (
        <>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
            {account.transaction_count > 0 && (
              <li>
                {t("trackers.accounts.becomes", {
                  count: account.transaction_count,
                  name,
                })}
              </li>
            )}
            {toClear > 0 && (
              <li>{t("trackers.accounts.cleared", { count: toClear })}</li>
            )}
            {account.in_expenses && (
              <li>{t("trackers.accounts.leavesExpenses")}</li>
            )}
          </ul>
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
          <Actions
            confirm={t("trackers.accounts.addConfirm")}
            loading={loading}
            onCancel={onCancel}
            onConfirm={onConfirm}
          />
        </>
      )}
    </Dialog>
  );
}

/** Frees an account. Ticked by default, it shows in Expenses again, so none of its entries
 *  in no category goes missing. */
export function RemoveAccountDialog({
  tracker,
  account,
  loading,
  error,
  refused = false,
  onConfirm,
  onCancel,
}: {
  tracker: Tracker;
  account: Account | null;
  loading: boolean;
  error: string | null;
  /** The server refused (409): the entries to sort out are on the tracker's page. */
  refused?: boolean;
  onConfirm: (showInExpenses: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [again, setAgain] = useState(true);
  const hintId = useId();
  useEffect(() => {
    if (account) setAgain(true);
  }, [account]);
  return (
    <Dialog
      open={!!account}
      onClose={onCancel}
      size="md"
      closeDisabled={loading}
      title={t("trackers.accounts.removeTitle", {
        account: account?.display_name ?? "",
        name: tracker.name,
      })}
    >
      {account && (
        <>
          <p className="text-sm">
            {t("trackers.accounts.removeKeeps", { name: tracker.name })}
          </p>
          <div className="flex flex-col gap-1">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={again}
                aria-describedby={hintId}
                onChange={(e) => setAgain(e.target.checked)}
              />
              {t("trackers.accounts.showAgain")}
            </label>
            <p id={hintId} className="pl-6 text-xs text-text-muted">
              {t(
                again
                  ? "trackers.accounts.showAgainOn"
                  : "trackers.accounts.removeHidden",
              )}
            </p>
          </div>
          {error && (
            <Alert tone="danger" role="alert">
              {error}
              {refused && (
                <Link
                  to="/trackers/{-$tab}"
                  params={{ tab: tracker.id }}
                  className="link mt-1 block text-sm"
                >
                  {t("trackers.accounts.open", { name: tracker.name })}
                </Link>
              )}
            </Alert>
          )}
          <Actions
            confirm={t("trackers.accounts.remove")}
            loading={loading}
            onCancel={onCancel}
            onConfirm={() => onConfirm(again)}
          />
        </>
      )}
    </Dialog>
  );
}
