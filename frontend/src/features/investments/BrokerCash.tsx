import { useId, useRef, useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ManualBalanceField,
  useBalanceInput,
} from "@/features/accounts/ManualBalanceField";
import { useAccounts } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { sign } from "@/shared/decimal";
import { formatDate, formatMoney, formatRelative } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Dialog } from "@/shared/ui/Dialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useToast } from "@/shared/ui/Toast";
import { investmentsKeys, type BrokerCash as Cash, type Overview } from "./api";

// Each Update toast has its own Undo, so two saves must not collapse into one.
let saves = 0;

/**
 * The cash the household keeps at its brokers and exchanges: listed here, where it is looked
 * at, but outside the investments total and the split. It counts in Cash available on the
 * Dashboard instead. Each manual one is updated in place with the same balance field Manage
 * account uses; synced exchanges (later) update on their own.
 */
export function BrokerCashCard({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const accounts = useAccounts().data;
  const [editing, setEditing] = useState<Cash | null>(null);
  const rows = overview.broker_cash;
  // The ISO code only earns its place once currencies mix, as on the Accounts tab.
  const mixed = new Set(rows.map((r) => r.currency)).size > 1;
  const synced = new Set(overview.exchanges.map((e) => e.account_id));

  return (
    <Card
      as="section"
      padded={false}
      aria-labelledby={headingId}
      className={`overflow-hidden ${className}`}
    >
      <SectionHeader
        className="p-4 sm:p-5"
        titleId={headingId}
        title={t("investments.cash.title")}
        description={t("investments.cash.description")}
      />
      <ul className="divide-y divide-border border-t border-border">
        {rows.map((row) => {
          const captured = accounts?.find((a) => a.id === row.account_id)
            ?.balance?.captured_at;
          return (
            <li
              key={row.account_id}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-4 py-3 sm:px-5"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span
                  title={row.display_name}
                  className="truncate text-sm font-medium text-text"
                >
                  {row.display_name}
                </span>
                <span className="text-xs text-text-muted">
                  {row.amount === null ? (
                    t("investments.cash.noBalance")
                  ) : captured ? (
                    <Trans
                      i18nKey="investments.cash.updated"
                      values={{
                        relative: formatRelative(captured, i18n.language),
                      }}
                      components={{
                        time: (
                          <time
                            dateTime={captured}
                            title={formatDate(captured, locale)}
                          />
                        ),
                      }}
                    />
                  ) : null}
                </span>
              </div>
              {/* No balance: nothing here, the line under the name says so. Never "0.00". */}
              <span className="flex items-baseline gap-1.5 whitespace-nowrap text-right">
                {row.amount !== null && (
                  <>
                    {mixed && (
                      <span className="text-xs text-text-muted">
                        {row.currency}
                      </span>
                    )}
                    <span
                      className={`text-sm font-semibold tabular-nums ${
                        sign(row.amount) < 0 ? "text-danger" : "text-text"
                      }`}
                    >
                      <Sensitive>
                        {formatMoney(row.amount, row.currency, locale)}
                      </Sensitive>
                    </span>
                  </>
                )}
              </span>
              {synced.has(row.account_id) ? (
                <span />
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={t("investments.cash.updateNamed", {
                    account: row.display_name,
                  })}
                  onClick={() => setEditing(row)}
                >
                  {t("investments.cash.update")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {editing && (
        <UpdateCashDialog cash={editing} onClose={() => setEditing(null)} />
      )}
    </Card>
  );
}

/** One field: the cash at one account, set to what the broker shows. */
function UpdateCashDialog({
  cash,
  onClose,
}: {
  cash: Cash;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const balance = useBalanceInput(cash.amount);
  const set = useSetCash();
  const save = useMutation({
    mutationFn: (amount: string) => set(cash, amount),
    onSuccess: onClose,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const amount = balance.check();
    if (amount === null) {
      field.current?.focus();
      return;
    }
    save.mutate(amount);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("investments.cash.dialogTitle", { account: cash.display_name })}
      initialFocus={field}
      closeDisabled={save.isPending}
    >
      <form
        noValidate
        onSubmit={submit}
        className="flex flex-col gap-5 sm:w-96"
      >
        <ManualBalanceField
          ref={field}
          name={cash.display_name}
          currency={cash.currency}
          current={cash.amount}
          {...balance.bind}
        />
        {save.isError && (
          <Alert tone="danger" role="alert">
            {errorMessage(save.error, t)}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={save.isPending}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Sets an account's manual balance and says so, with an Undo that sets the previous one back
 * (none when there was no balance before: there is nothing to go back to).
 */
function useSetCash() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const locale = useLocale();
  const [hidden] = useHideAmounts();
  const put = async (accountId: string, amount: string) =>
    unwrap(
      await api.PUT("/accounts/{account_id}/balance", {
        params: { path: { account_id: accountId } },
        body: { amount },
      }),
    );
  // The cash counts in Home's Cash available and on the Accounts tab; the overview lists it.
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["accounts"] }),
      qc.invalidateQueries({ queryKey: investmentsKeys.overviews }),
    ]);
  return async (cash: Cash, amount: string) => {
    const saved = await put(cash.account_id, amount);
    void refresh();
    const previous = cash.amount;
    toast.push({
      kind: "success",
      // Plain text: under "Hide amounts" it says "hidden" rather than the figure.
      message: t("investments.cash.saved", {
        account: cash.display_name,
        amount: hidden
          ? t("common.amountHidden")
          : formatMoney(saved.amount, saved.currency, locale),
      }),
      dedupeKey: `cash-${cash.account_id}-${++saves}`,
      action:
        previous === null
          ? undefined
          : {
              label: t("common.undo"),
              onClick: () =>
                void put(cash.account_id, previous).then(refresh, (e) =>
                  toast.push({ kind: "error", message: errorMessage(e, t) }),
                ),
            },
    });
    return saved;
  };
}
