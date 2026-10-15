import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Account } from "@/features/accounts/useAccounts";
import { useCategories } from "@/features/categories/useCategories";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { FieldError } from "@/shared/ui/field";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { useSummary, type Txn } from "../api";
import {
  directionAndAmount,
  parseUnsigned,
  signedAmount,
  type Direction,
} from "../amountInput";
import { todayIso } from "../month";
import { useManualEntries, useShownAccounts } from "./useManualEntries";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

type Props = {
  /** The entry to edit; without one, the dialog adds a new entry. */
  entry?: Txn;
  /** The month being viewed: where a new entry's date starts, and what its toast compares. */
  month: string;
  onClose: () => void;
  /** Add mode: the entry just added, before the dialog closes. */
  onAdded?: (entry: Txn) => void;
};

/**
 * Add a transaction by hand, or edit one (`entry`). Mount it while open. In add mode it waits
 * for the accounts, so the field it focuses first is there when it opens.
 */
export function ManualEntryDialog(p: Props) {
  const accounts = useShownAccounts();
  if (!p.entry && !accounts) return null;
  return <EntryForm {...p} accounts={accounts ?? []} />;
}

/**
 * Today when the month being viewed is this one (or later), or one imported as totals, where
 * entries can't go; else its 1st, so the new entry shows in the list being looked at.
 */
function startDay(month: string, imported: boolean) {
  const today = todayIso();
  return imported || month >= today.slice(0, 7) ? today : `${month}-01`;
}

function EntryForm({
  entry,
  month,
  onClose,
  onAdded,
  accounts,
}: Props & { accounts: Account[] }) {
  const { t } = useTranslation();
  const categories = (useCategories().data ?? []).filter((c) => !c.archived_at);
  const imported = useSummary(month).data?.source === "imported";
  const { add, edit } = useManualEntries(month);
  const dirId = useId();
  const accountRef = useRef<HTMLSelectElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  // Hand entries are mostly cash: the first account kept by hand, else the first shown.
  const [accountId, setAccountId] = useState(
    () => (accounts.find((a) => a.kind !== "bank") ?? accounts[0])?.id,
  );
  const account = accounts.find((a) => a.id === accountId);
  const [start] = useState(() =>
    entry ? directionAndAmount(entry.amount) : null,
  );
  const [direction, setDirection] = useState<Direction>(
    start?.direction ?? "out",
  );
  const [amount, setAmount] = useState(start?.amount ?? "");
  // What the person typed (stored as the counterparty), not the list's cleaned-up text: a
  // save sends the field back whole, so starting from "Shop" would lose "CRDT Shop".
  const [description, setDescription] = useState(
    (entry?.source === "manual" ? entry.counterparty_name : null) ??
      entry?.description ??
      "",
  );
  // Unset until the person picks a date, so the start follows the month's summary as it loads.
  const [typedDay, setTypedDay] = useState<string>();
  const day = typedDay ?? entry?.effective_date ?? startDay(month, imported);
  const [categoryId, setCategoryId] = useState("");
  const [errors, setErrors] = useState<{
    account?: string;
    description?: string;
    amount?: string;
    day?: string;
  }>({});
  const [failure, setFailure] = useState<string>();
  const pending = add.isPending || edit.isPending;
  const currency = entry?.currency ?? account?.currency ?? "";

  // Focus goes back where it came from (Add transaction, or the row's ⋯): the dialog leaves
  // the page by unmounting, which hands focus to nothing on its own.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected
      )
        opener.focus();
    },
    [opener],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    const magnitude = parseUnsigned(amount);
    const next = {
      // Only when every account was hidden or archived while the dialog was open.
      account:
        !entry && !account ? t("expenses.manual.accountError") : undefined,
      description: description.trim()
        ? undefined
        : t("expenses.manual.descriptionError"),
      amount: magnitude ? undefined : t("expenses.manual.amountError"),
      day:
        DAY.test(day) && day <= todayIso()
          ? undefined
          : t("expenses.manual.dayError"),
    };
    setErrors(next);
    // The first field to fix, in the order the form reads.
    const first = next.description
      ? descriptionRef
      : next.amount
        ? amountRef
        : next.day
          ? dateRef
          : null;
    if (first || !magnitude || next.account) {
      first?.current?.focus();
      return;
    }
    const fields = {
      effective_date: day,
      amount: signedAmount(direction, magnitude),
      description: description.trim(),
    };
    setFailure(undefined);
    try {
      if (entry) await edit.mutateAsync({ id: entry.id, body: fields });
      else if (account) {
        // Awaited first: inside `onAdded?.(…)` the save would be skipped without a callback.
        const added = await add.mutateAsync({
          account_id: account.id,
          ...fields,
          category_id: categoryId || null,
        });
        onAdded?.(added);
      }
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  }

  const accountName = entry ? entry.account_name : account?.display_name;
  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={pending}
      initialFocus={!entry && accounts.length > 1 ? accountRef : descriptionRef}
      title={t(
        entry ? "expenses.manual.editTitle" : "expenses.manual.addTitle",
      )}
    >
      <form
        onSubmit={(e) => void submit(e)}
        noValidate
        className="flex flex-col gap-4"
      >
        {!entry && accounts.length > 1 ? (
          <Select
            ref={accountRef}
            label={t("expenses.manual.account")}
            value={account?.id ?? ""}
            onChange={(e) => setAccountId(e.target.value)}
            options={accounts.map((a) => ({
              value: a.id,
              label: `${a.display_name} · ${a.currency}`,
            }))}
          />
        ) : (
          // Nothing to choose: the account is named, not offered.
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-text">
              {t("expenses.manual.account")}
            </span>
            <span className="text-sm text-text">{accountName}</span>
            {errors.account && <FieldError>{errors.account}</FieldError>}
            {entry && (
              <p className="text-xs text-text-muted">
                {t("expenses.manual.accountFixed")}
              </p>
            )}
          </div>
        )}
        {/* Below the control just used, so nothing moves under the pointer. */}
        {!entry && account?.kind === "bank" && (
          <Alert tone="info" role="status">
            {t("expenses.manual.bankNote", { account: account.display_name })}
          </Alert>
        )}
        <Input
          ref={descriptionRef}
          label={t("expenses.manual.description")}
          hint={t("expenses.manual.descriptionHint")}
          error={errors.description}
          maxLength={140}
          autoComplete="off"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            setErrors((x) => ({ ...x, description: undefined }));
          }}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          {/* Both choices in view and one tap apart, like the table's view presets. */}
          <div className="flex flex-col gap-1.5">
            <span id={dirId} className="text-sm font-medium text-text">
              {t("expenses.manual.direction")}
            </span>
            <div
              role="group"
              aria-labelledby={dirId}
              className="flex h-10 gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
            >
              {(["out", "in"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={direction === d}
                  onClick={() => setDirection(d)}
                  className={`flex flex-1 items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-3 text-sm text-text transition-colors ${direction === d ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
                >
                  {t(`expenses.manual.${d}`)}
                </button>
              ))}
            </div>
          </div>
          <Input
            ref={amountRef}
            label={t("expenses.manual.amount", { currency })}
            hint={t("expenses.manual.amountHint")}
            error={errors.amount}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setErrors((x) => ({ ...x, amount: undefined }));
            }}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            ref={dateRef}
            type="date"
            label={t("expenses.manual.date")}
            max={todayIso()}
            error={errors.day}
            value={day}
            onChange={(e) => {
              setTypedDay(e.target.value);
              setErrors((x) => ({ ...x, day: undefined }));
            }}
          />
          {/* A row's category has its own picker: only a new entry sets one here. */}
          {!entry && (
            <Select
              label={t("expenses.manual.category")}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              options={[
                { value: "", label: t("expenses.manual.noCategory") },
                ...categories.map((c) => ({
                  value: c.id,
                  label: `${c.emoji} ${c.name}`,
                })),
              ]}
            />
          )}
        </div>
        {failure && (
          <Alert tone="danger" role="alert">
            {failure}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={pending}>
            {t(entry ? "common.save" : "expenses.manual.addAction")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
