import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { formatMoney } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { useAccountMutations, type Account } from "./useAccounts";

type Props = {
  account: Account;
  onClose: () => void;
};

/**
 * PSD2 lets a bank demand re-authentication after roughly four unattended fetches a day, so
 * six hours already sits at the ceiling; anything more frequent would only manufacture
 * `rate_limited`. A fixed set of safe presets, never a free number.
 */
export const SYNC_INTERVAL_OPTIONS = [6, 12, 24] as const;

/**
 * Everything the accounts table doesn't carry for one account: sync settings and history
 * depth for a bank account, the manual balance for a manual one, and (for both) Sync now and
 * Archive.
 */
export function ManageAccountDialog({ account, onClose }: Props) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { update, setBalance, archive, syncNow } = useAccountMutations();

  const [historyDays, setHistoryDays] = useState(String(account.history_days));
  // Kept as the raw decimal string the API gave us: this never goes through a float, and the
  // value being replaced stays visible (below the field) while it's edited.
  const [balanceInput, setBalanceInput] = useState(
    account.balance?.amount ?? "",
  );
  const [confirmingArchive, setConfirmingArchive] = useState(false);

  const isManual = account.kind === "manual";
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

  function saveBalance() {
    // Explicit Save only — never on blur. A mistyped category name is an annoyance; a
    // mistyped balance silently becomes the household's net worth.
    setBalance.mutate({ id: account.id, amount: balanceInput.trim() });
  }

  function confirmArchive() {
    archive.mutate(account.id, {
      onSuccess: () => {
        setConfirmingArchive(false);
        onClose();
      },
    });
  }

  return (
    <>
      <Dialog open onClose={onClose} title={account.display_name}>
        <div className="flex flex-col gap-4">
          {identity.length > 0 && (
            <p className="text-sm text-text-muted">{identity.join(" · ")}</p>
          )}

          {!isManual && (
            <>
              <Select
                className="w-full max-w-xs"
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
                className="w-32"
                type="number"
                label={t("accounts.manage.history")}
                hint={t("accounts.manage.historyHint")}
                min={1}
                max={730}
                value={historyDays}
                onChange={(e) => setHistoryDays(e.target.value)}
                onBlur={saveHistoryDays}
              />
              <p className="text-sm text-text-muted">
                {t("accounts.manage.transactionCount", {
                  count: account.transaction_count,
                })}
              </p>
              <div>
                <Button
                  variant="secondary"
                  aria-label={t("accounts.syncNamed", {
                    name: account.display_name,
                  })}
                  loading={syncNow.isPending}
                  onClick={() =>
                    syncNow.mutate({
                      id: account.id,
                      name: account.display_name,
                    })
                  }
                >
                  {t("accounts.syncNow")}
                </Button>
              </div>
            </>
          )}

          {isManual && account.balance && (
            <div className="flex flex-col gap-2">
              <Input
                className="w-40"
                label={t("accounts.manage.balance")}
                inputMode="decimal"
                value={balanceInput}
                onChange={(e) => setBalanceInput(e.target.value)}
              />
              <p className="text-xs text-text-muted">
                {t("accounts.manage.previousBalance", {
                  amount: formatMoney(
                    account.balance.amount,
                    account.balance.currency,
                    locale,
                  ),
                })}
              </p>
              <div>
                <Button loading={setBalance.isPending} onClick={saveBalance}>
                  {t("common.save")}
                </Button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-text-muted/20 pt-4">
            <Button variant="ghost" onClick={() => setConfirmingArchive(true)}>
              {t("accounts.manage.archive")}
            </Button>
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
    </>
  );
}
