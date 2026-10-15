import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, RefreshCw, Trash2 } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { SectionHeader } from "@/shared/ui/Card";
import { formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { useLocale } from "@/features/household/useLocale";
import { AccountNameField } from "./AccountNameField";
import { AccountPlanSection } from "./AccountPlanSection";
import { amountForInput } from "./amount";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import { focusAccountsHeading } from "./focus";
import { useAccountMutations, useAccounts, type Account } from "./useAccounts";
import type { SyncRowState } from "./useSyncTracking";

type Props = {
  account: Account;
  onClose: () => void;
  /** Hands a started sync to the accounts list's tracking, so the row shows it as it would
   *  for its own Sync now button. */
  onSyncStarted?: (accountId: string, runId: string, name: string) => void;
  /** The account's sync as the list tracks it: the button spins until its run is done. */
  syncState?: SyncRowState;
};

/**
 * PSD2 lets a bank demand re-authentication after roughly four unattended fetches a day, so
 * six hours already sits at the ceiling; anything more frequent would only manufacture
 * `rate_limited`. A fixed set of safe presets, never a free number.
 */
export const SYNC_INTERVAL_OPTIONS = [6, 12, 24] as const;

/**
 * Everything the accounts table doesn't carry for one account: its name, then sync settings
 * and history depth for a bank account, the manual balance for a manual one, then (for both)
 * the account's monthly-plan role and whether it shows in Expenses, and Archive and Delete.
 */
export function ManageAccountDialog({
  account: opened,
  onClose,
  onSyncStarted,
  syncState,
}: Props) {
  const { t } = useTranslation();
  // The account as the list has it now, so the title follows a rename and the sync interval a
  // change; the one it was opened with until the list has it (or once it no longer does).
  const account = useAccounts().data?.find((a) => a.id === opened.id) ?? opened;
  const locale = useLocale();
  const [amountsHidden] = useHideAmounts();
  const { update, setBalance, archive, syncNow } = useAccountMutations();

  const [historyDays, setHistoryDays] = useState(String(account.history_days));
  // Kept as the raw decimal string the API gave us: this never goes through a float, and the
  // value being replaced stays visible (below the field) while it's edited.
  const [balanceInput, setBalanceInput] = useState(
    account.balance ? amountForInput(account.balance.amount) : "",
  );
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const planTitleId = useId();

  const isManual = account.kind === "manual";
  // Nothing syncs on a disconnected connection, so its sync controls would only mislead.
  const disconnected = account.connection_status === "revoked";
  const identity = [
    account.aspsp_name,
    account.product,
    account.iban_tail ? `••••${account.iban_tail}` : null,
  ].filter(Boolean);

  function saveHistoryDays() {
    const parsed = Number(historyDays);
    if (Number.isFinite(parsed) && parsed !== account.history_days) {
      update.mutate({ id: account.id, patch: { history_days: parsed } });
    }
  }

  // Compared as trimmed strings (never Number): the API's "2300.0000" shows as "2300.00".
  const balanceDirty =
    !!account.balance &&
    balanceInput.trim() !== amountForInput(account.balance.amount);

  function saveBalance() {
    // Explicit Save only — never on blur. A mistyped category name is an annoyance; a
    // mistyped balance silently becomes the household's net worth.
    setBalance.mutate({ id: account.id, amount: balanceInput.trim() });
  }

  function confirmArchive() {
    archive.mutate(
      { id: account.id, name: account.display_name },
      {
        onSuccess: () => {
          setConfirmingArchive(false);
          onClose();
        },
      },
    );
  }

  return (
    <>
      <Dialog open onClose={onClose} title={account.display_name}>
        <div className="flex flex-col gap-5 sm:w-96">
          {identity.length > 0 && (
            <p className="-mt-3 text-sm text-text-muted">
              {identity.join(" · ")}
            </p>
          )}

          <AccountNameField account={account} />

          {!isManual && disconnected && (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-text-muted">
                {t("accounts.manage.transactionCount", {
                  count: account.transaction_count,
                })}
              </p>
              <p className="text-xs text-text-muted">
                {t("accounts.manage.disconnectedHint", {
                  bank: account.aspsp_name,
                })}
              </p>
            </div>
          )}

          {!isManual && !disconnected && (
            <div className="flex flex-col gap-4">
              <Select
                className="w-full"
                label={t("accounts.manage.interval")}
                value={String(account.sync_interval_hours)}
                onChange={(e) =>
                  update.mutate({
                    id: account.id,
                    patch: { sync_interval_hours: Number(e.target.value) },
                  })
                }
                options={SYNC_INTERVAL_OPTIONS.map((hours) => ({
                  value: String(hours),
                  label: t(`accounts.manage.interval${hours}`),
                }))}
              />
              <Input
                className="w-32 tabular-nums"
                type="number"
                label={t("accounts.manage.history")}
                hint={t("accounts.manage.historyHint")}
                min={1}
                max={730}
                value={historyDays}
                onChange={(e) => setHistoryDays(e.target.value)}
                onBlur={saveHistoryDays}
              />
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <p className="text-sm text-text-muted">
                  {t("accounts.manage.transactionCount", {
                    count: account.transaction_count,
                  })}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
                  aria-label={t("accounts.syncNamed", {
                    name: account.display_name,
                  })}
                  loading={syncNow.isPending || syncState?.phase === "polling"}
                  onClick={() =>
                    syncNow.mutate(
                      { id: account.id, name: account.display_name },
                      {
                        onSuccess: (run) =>
                          onSyncStarted?.(
                            account.id,
                            run.id,
                            account.display_name,
                          ),
                      },
                    )
                  }
                >
                  {t("accounts.syncNow")}
                </Button>
              </div>
            </div>
          )}

          {isManual && account.balance && (
            <div className="flex flex-col gap-3">
              <Input
                className="w-48 text-right tabular-nums"
                label={t("accounts.manage.balance")}
                inputMode="decimal"
                // The value being replaced stays in view, as the field's hint, while it's edited.
                // The hint is plain text, so it cannot blur: under "Hide amounts" it says
                // "hidden" in place of the balance.
                hint={t("accounts.manage.previousBalance", {
                  amount: amountsHidden
                    ? t("common.amountHidden")
                    : formatMoney(
                        account.balance.amount,
                        account.balance.currency,
                        locale,
                      ),
                })}
                value={balanceInput}
                onChange={(e) => setBalanceInput(e.target.value)}
              />
              <div className="flex justify-end">
                <Button
                  loading={setBalance.isPending}
                  disabled={!balanceDirty}
                  onClick={saveBalance}
                >
                  {t("common.save")}
                </Button>
              </div>
            </div>
          )}

          <section
            aria-labelledby={planTitleId}
            className="flex flex-col gap-4 border-t border-border pt-4"
          >
            <SectionHeader
              as="h3"
              titleId={planTitleId}
              title={t("accounts.plan.title")}
            />
            <AccountPlanSection account={account} />
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {/* Not a danger button: archiving is undone from the archived list. The confirm
                  step still says so before anything happens. Archive keeps the left slot: it
                  is the recommended way to get an account out of the way. */}
              <Button
                variant="secondary"
                icon={<Archive aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setConfirmingArchive(true)}
              >
                {t("accounts.manage.archive")}
              </Button>
              {/* Not red either: the red button is the one inside the confirm dialog. */}
              <Button
                variant="secondary"
                icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                onClick={() => setConfirmingDelete(true)}
              >
                {t("accounts.manage.delete")}
              </Button>
            </div>
            <Button variant="secondary" onClick={onClose}>
              {t("common.close")}
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={confirmingArchive}
        title={t("accounts.manage.archiveTitle", {
          name: account.display_name,
        })}
        body={t("accounts.manage.archiveWarning")}
        confirmLabel={t("accounts.manage.archiveConfirm")}
        loading={archive.isPending}
        onConfirm={confirmArchive}
        onCancel={() => setConfirmingArchive(false)}
      />

      {confirmingDelete && (
        <DeleteAccountDialog
          account={account}
          onClose={() => setConfirmingDelete(false)}
          onArchived={onClose}
          onDeleted={() => {
            onClose();
            focusAccountsHeading();
          }}
        />
      )}
    </>
  );
}
