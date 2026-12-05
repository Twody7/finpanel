import { useId, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Select } from "@/shared/ui/Select";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import type { Account } from "@/features/accounts/useAccounts";
import { fetchAccountPreview, useTrackerSetup, type Tracker } from "../api";
import { AddAccountDialog, RemoveAccountDialog } from "./AccountConfirmDialogs";

/** Cash at a broker or an exchange and a wallet are investments' places, never a tracker's. */
const NOT_OWNABLE = new Set(["broker_cash", "exchange_cash", "crypto_wallet"]);

/** An account the tracker may take: an open bank or hand-kept one that is no child's and no
 *  other tracker's (the server checks the same). */
const eligible = (a: Account) =>
  (a.kind === "bank" || a.kind === "manual") &&
  !(a.manual_kind && NOT_OWNABLE.has(a.manual_kind)) &&
  a.owner_child_id === null &&
  !a.archived_at &&
  !a.tracker_id;

export function OwnAccounts({
  tracker,
  accounts,
}: {
  tracker: Tracker;
  accounts: Account[];
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const titleId = useId();
  const descId = useId();
  const hintId = useId();
  const { addAccount, removeAccount } = useTrackerSetup(tracker.id);
  const [chosen, setChosen] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [adding, setAdding] = useState<{
    account: Account;
    toClear: number;
  } | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);

  const own = tracker.account_ids
    .map((id) => accounts.find((a) => a.id === id))
    .filter((a): a is Account => !!a);
  const offered = accounts.filter(eligible);
  const name = tracker.name;

  const preview = async () => {
    const account = offered.find((a) => a.id === chosen);
    if (!account) return;
    setError(null);
    setPreviewing(true);
    try {
      const { to_clear } = await fetchAccountPreview(tracker.id, account.id);
      setDialogError(null);
      setAdding({ account, toClear: to_clear });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setPreviewing(false);
    }
  };

  const kindText = (a: Account) =>
    a.kind === "bank"
      ? [t("trackers.accounts.kind.bank"), a.iban_tail && `••••${a.iban_tail}`]
          .filter(Boolean)
          .join(" · ")
      : t("trackers.accounts.kind.manual");

  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-3`}
    >
      <SectionHeader
        titleId={titleId}
        title={t("trackers.accounts.title")}
        description={
          <span id={descId}>
            {t("trackers.accounts.description", { name })}
          </span>
        }
      />
      {own.length === 0 ? (
        <p className="text-sm text-text-muted">{t("trackers.accounts.none")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {own.map((a) => (
            <li key={a.id} className="flex min-h-11 items-center gap-3 py-1">
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <span className="truncate text-sm font-medium">
                  {a.display_name}
                </span>
                <span className="text-xs text-text-muted">{kindText(a)}</span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("trackers.accounts.removeNamed", {
                  account: a.display_name,
                  name,
                })}
                onClick={() => {
                  setDialogError(null);
                  setRefused(false);
                  setRemoving(a);
                }}
              >
                {t("trackers.accounts.remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {offered.length === 0 ? (
        <p className="text-xs text-text-muted">{t("trackers.accounts.hint")}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-full max-w-xs">
              <Select
                label={t("trackers.accounts.add")}
                aria-describedby={hintId}
                value={chosen}
                onChange={(e) => setChosen(e.target.value)}
                options={[
                  { value: "", label: t("trackers.accounts.choose") },
                  ...offered.map((a) => ({
                    value: a.id,
                    label: a.display_name,
                  })),
                ]}
              />
            </div>
            <Button
              variant="secondary"
              disabled={!chosen}
              loading={previewing}
              onClick={() => void preview()}
            >
              {t("trackers.accounts.addButton")}
            </Button>
          </div>
          <p id={hintId} className="text-xs text-text-muted">
            {t("trackers.accounts.hint")}
          </p>
        </div>
      )}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <AddAccountDialog
        tracker={tracker}
        account={adding?.account ?? null}
        toClear={adding?.toClear ?? 0}
        loading={addAccount.isPending}
        error={dialogError}
        onCancel={() => setAdding(null)}
        onConfirm={() => {
          if (!adding) return;
          const { account, toClear } = adding;
          addAccount.mutate(account.id, {
            onSuccess: () => {
              setAdding(null);
              setChosen("");
              toast.push({
                kind: "success",
                message: t("trackers.accounts.added", {
                  account: account.display_name,
                  name,
                }),
                // Entries that lost a category are worth a look on the tracker's page.
                action:
                  toClear > 0
                    ? {
                        label: t("trackers.accounts.open", { name }),
                        onClick: () =>
                          void navigate({
                            to: "/trackers/{-$tab}",
                            params: { tab: tracker.id },
                          }),
                      }
                    : undefined,
              });
            },
            onError: (e) => setDialogError(errorMessage(e, t)),
          });
        }}
      />
      <RemoveAccountDialog
        tracker={tracker}
        account={removing}
        loading={removeAccount.isPending}
        error={dialogError}
        refused={refused}
        onCancel={() => setRemoving(null)}
        onConfirm={(showInExpenses) => {
          if (!removing) return;
          const account = removing;
          removeAccount.mutate(
            { accountId: account.id, showInExpenses },
            {
              onSuccess: () => {
                setRemoving(null);
                toast.push({
                  kind: "success",
                  message: t("trackers.accounts.removed", {
                    account: account.display_name,
                    name,
                  }),
                });
              },
              onError: (e) => {
                setRefused(isApiError(e) && e.status === 409);
                setDialogError(errorMessage(e, t));
              },
            },
          );
        }}
      />
    </section>
  );
}
