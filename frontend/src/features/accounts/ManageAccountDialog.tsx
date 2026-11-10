import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, Trash2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { linkSentence } from "@/shared/linkSentence";
import { Dialog } from "@/shared/ui/Dialog";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useChildName } from "@/features/children/api";
import { AccountNameField } from "./AccountNameField";
import { AccountOwnerSelect } from "./AccountOwnerSelect";
import { AccountPlanSection } from "./AccountPlanSection";
import { useLocale } from "@/features/household/useLocale";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import { focusAccountsHeading } from "./focus";
import {
  balanceForInput,
  ManualBalanceField,
  useBalanceInput,
} from "./ManualBalanceField";
import { ArchiveAccountDialog } from "./ArchiveAccountDialog";
import {
  isWallet,
  useAccountMutations,
  useAccounts,
  type Account,
} from "./useAccounts";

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
 * Everything the accounts table doesn't carry for one account: its name, then sync settings
 * and history depth for a bank account, the manual balance for a manual one, then (for all)
 * the account's monthly-plan role and, but for Kraken's, whether it shows in Expenses, and
 * Archive and Delete. A crypto wallet has neither a balance nor a plan section: one line says
 * its coins are recorded on Investments instead.
 */
export function ManageAccountDialog({ account: opened, onClose }: Props) {
  const { t } = useTranslation();
  const locale = useLocale();
  // The account as the list has it now, so the title follows a rename and the sync interval a
  // change; the one it was opened with until the list has it (or once it no longer does).
  const account = useAccounts().data?.find((a) => a.id === opened.id) ?? opened;
  const { update, setBalance } = useAccountMutations();

  const [historyDays, setHistoryDays] = useState(String(account.history_days));
  // Kept as the raw decimal string the API gave us: this never goes through a float, and the
  // value being replaced stays visible (below the field) while it's edited.
  const balance = useBalanceInput(account.balance?.amount);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const planTitleId = useId();

  const isManual = account.kind === "manual";
  const wallet = isWallet(account);
  // A bank's own settings (interval, history, its transactions): neither a manual account
  // nor Kraken's has them. Kraken syncs every 6 hours, keeps no transactions, and its cash
  // comes from Kraken.
  const isBank = account.kind === "bank";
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
    balance.value.trim() !== balanceForInput(account.balance.amount, locale);

  function saveBalance() {
    // Explicit Save only — never on blur. A mistyped category name is an annoyance; a
    // mistyped balance silently becomes the household's net worth.
    const amount = balance.check();
    if (amount !== null) setBalance.mutate({ id: account.id, amount });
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

          {/* Whose it is: part of what the account is, next to its name. Only while children
              are on and one exists. */}
          <AccountOwnerSelect account={account} />

          {isBank && disconnected && (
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

          {isBank && !disconnected && (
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
              <p className="border-t border-border pt-4 text-sm text-text-muted">
                {t("accounts.manage.transactionCount", {
                  count: account.transaction_count,
                })}
              </p>
            </div>
          )}

          {wallet && <WalletHint account={account} />}

          {isManual && !wallet && account.balance && (
            <div className="flex flex-col gap-3">
              <ManualBalanceField
                name={account.display_name}
                currency={account.balance.currency}
                current={account.balance.amount}
                {...balance.bind}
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

          {/* A wallet takes no part in the plan and has no entries for Expenses. */}
          {!wallet && (
            <section
              aria-labelledby={planTitleId}
              className="flex flex-col gap-4 border-t border-border pt-4"
            >
              <SectionHeader
                as="h3"
                titleId={planTitleId}
                title={t(
                  account.kind === "exchange"
                    ? "accounts.plan.titlePlanOnly"
                    : "accounts.plan.title",
                )}
              />
              <AccountPlanSection account={account} />
            </section>
          )}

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

      {confirmingArchive && (
        <ArchiveAccountDialog
          account={account}
          onCancel={() => setConfirmingArchive(false)}
          onArchived={() => {
            setConfirmingArchive(false);
            onClose();
          }}
        />
      )}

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

/**
 * Where a crypto wallet's coins are recorded: Investments, or the child's page (by name) for a
 * wallet in their name; plain words if that child isn't listed, a placeholder while it is read.
 */
function WalletHint({ account }: { account: Account }) {
  const { t } = useTranslation();
  const child = useChildName(account.owner_child_id);
  if (account.owner_child_id && child.pending)
    return <Skeleton className="h-5 w-full" />;
  if (account.owner_child_id && !child.name)
    return (
      <p className="text-sm text-text-muted">
        {t("accounts.manage.walletHintChildUnknown")}
      </p>
    );
  return (
    <p className="text-sm text-text-muted">
      {linkSentence(
        account.owner_child_id
          ? t("accounts.manage.walletHintChild", { name: child.name })
          : t("accounts.manage.walletHint"),
        (label) => (
          <AppLink
            to={
              account.owner_child_id
                ? `/children/${account.owner_child_id}`
                : "/investments"
            }
            className="link"
          >
            {label}
          </AppLink>
        ),
      )}
    </p>
  );
}
