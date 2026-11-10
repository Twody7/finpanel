import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Trash2 } from "lucide-react";
import { balanceForInput } from "@/features/accounts/ManualBalanceField";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { IconButton } from "@/shared/ui/IconButton";
import { Input } from "@/shared/ui/Input";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import {
  useDeleteValue,
  useUpdateValue,
  useValues,
  type Item,
  type Value,
} from "./api";
import { fullDay, parseValue, today, validDay } from "./items";
import { AmountInput } from "./ValueDialog";

/** Date, amount, then the row's two icon buttons (Delete before Edit). */
const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-center gap-x-4 px-1 py-2";

type Mode = { id: string; kind: "edit" | "delete" } | null;

/**
 * An item's dated values, newest first, each edited or deleted in place: no dialog over this
 * one. The oldest is where the item starts. An item keeps at least one value, so the only one
 * has no Delete (its slot stays, so Edit never moves).
 */
export function ValuesDialog({
  item,
  onClose,
}: {
  item: Item;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const toast = useToast();
  const values = useValues(item.id);
  const remove = useDeleteValue();
  const ids = useId();
  const [mode, setMode] = useState<Mode>(null);
  const [failure, setFailure] = useState<string>();
  const owned = item.side === "owned";
  const amountLabel = t(
    owned ? "networth.form.value" : "networth.form.amountOwed",
  );
  const list = [...(values.data ?? [])].sort((a, b) =>
    a.day < b.day ? 1 : a.day > b.day ? -1 : 0,
  );
  const editId = (v: Value) => `${ids}-edit-${v.id}`;
  // After the form or question goes, focus comes back to a row's Edit (a tick later, once
  // the row shows it again), else the dialog's Close.
  const focusLater = (id: string) =>
    setTimeout(() => document.getElementById(id)?.focus(), 0);

  function leave(v: Value) {
    setMode(null);
    focusLater(editId(v));
  }

  async function confirmDelete(v: Value) {
    setFailure(undefined);
    try {
      await remove.mutateAsync({ itemId: item.id, valueId: v.id });
      toast.push({
        kind: "success",
        message: t("networth.items.updated", { name: item.name }),
      });
      setMode(null);
      const next = list.find((x) => x.id !== v.id);
      focusLater(next ? editId(next) : `${ids}-close`);
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={remove.isPending}
      title={t("networth.values.title", { name: item.name })}
    >
      <div className="flex flex-col gap-2">
        <div
          aria-hidden="true"
          className={`${ROW} border-b border-border py-1.5 text-xs font-medium text-text-muted`}
        >
          <span>{t("networth.update.date")}</span>
          <span className="text-right">{amountLabel}</span>
          <span />
        </div>
        {values.isPending ? (
          <div aria-busy="true" className="flex flex-col">
            {[0, 1, 2].map((i) => (
              <div key={i} className={ROW}>
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-8 w-full" />
              </div>
            ))}
          </div>
        ) : values.isError ? (
          <Alert tone="danger" role="alert">
            {errorMessage(values.error, t)}
          </Alert>
        ) : (
          // Past eight rows it scrolls, and the height ends mid-row so more shows.
          <ul className="max-h-[25.5rem] divide-y divide-border overflow-y-auto">
            {list.map((v, i) => {
              const day = fullDay(v.day, vocab);
              const start = i === list.length - 1;
              const editing = mode?.id === v.id && mode.kind === "edit";
              const asking = mode?.id === v.id && mode.kind === "delete";
              return (
                <li key={v.id}>
                  {editing ? (
                    <EditValue
                      item={item}
                      value={v}
                      others={list.filter((x) => x.id !== v.id)}
                      amountLabel={amountLabel}
                      onDone={(saved) => {
                        if (saved)
                          toast.push({
                            kind: "success",
                            message: t("networth.items.updated", {
                              name: item.name,
                            }),
                          });
                        leave(v);
                      }}
                    />
                  ) : asking ? (
                    <AskDelete
                      busy={remove.isPending}
                      onCancel={() => leave(v)}
                      onConfirm={() => void confirmDelete(v)}
                    />
                  ) : (
                    <div className={ROW}>
                      <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-text">
                        <span data-day="">{day}</span>
                        {start && <Badge>{t("networth.values.start")}</Badge>}
                      </span>
                      <span className="whitespace-nowrap text-right text-sm tabular-nums text-text">
                        <Sensitive>
                          {formatMoney(v.amount, item.currency, locale)}
                        </Sensitive>
                      </span>
                      <span className="flex justify-end gap-1">
                        {list.length > 1 ? (
                          <IconButton
                            size="sm"
                            label={t("networth.values.deleteOf", { day })}
                            icon={
                              <Trash2 aria-hidden="true" className="h-4 w-4" />
                            }
                            onClick={() => {
                              setFailure(undefined);
                              setMode({ id: v.id, kind: "delete" });
                            }}
                          />
                        ) : (
                          <span aria-hidden="true" className="block h-8 w-8" />
                        )}
                        <IconButton
                          id={editId(v)}
                          size="sm"
                          label={t("networth.values.editOf", { day })}
                          icon={
                            <Pencil aria-hidden="true" className="h-4 w-4" />
                          }
                          onClick={() => {
                            setFailure(undefined);
                            setMode({ id: v.id, kind: "edit" });
                          }}
                        />
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {failure && (
        <Alert tone="danger" role="alert">
          {failure}
        </Alert>
      )}
      <div className="flex justify-end">
        <Button
          id={`${ids}-close`}
          variant="secondary"
          onClick={onClose}
          disabled={remove.isPending}
        >
          {t("networth.values.close")}
        </Button>
      </div>
    </Dialog>
  );
}

/** "Delete this value?" in the row, Cancel first and focused: Enter must not delete. */
function AskDelete({
  busy,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 py-2">
      <span className="text-sm text-text">{t("networth.values.confirm")}</span>
      <span className="flex gap-2">
        <Button
          ref={cancelRef}
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          {t("networth.form.cancel")}
        </Button>
        <Button size="sm" variant="danger" loading={busy} onClick={onConfirm}>
          {t("networth.delete.confirm")}
        </Button>
      </span>
    </div>
  );
}

type Errors = { day?: string; amount?: string; other?: string };

/** One value as a small form in its row: its date and amount, Cancel and Save. Esc cancels. */
function EditValue({
  item,
  value,
  others,
  amountLabel,
  onDone,
}: {
  item: Item;
  value: Value;
  /** The item's other values: a day one of them has is taken. */
  others: Value[];
  amountLabel: string;
  onDone: (saved: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const update = useUpdateValue();
  const max = today();
  const amountRef = useRef<HTMLInputElement>(null);
  const [day, setDay] = useState(value.day);
  const [amount, setAmount] = useState(() =>
    balanceForInput(value.amount, locale),
  );
  const [errors, setErrors] = useState<Errors>({});
  // The amount is what changes most: the form opens there.
  useEffect(() => amountRef.current?.focus(), []);

  const taken = (d: string) =>
    t("networth.values.taken", { day: fullDay(d, vocab) });
  const dayError = (d: string) =>
    !validDay(d, max)
      ? t("networth.form.dateMax")
      : others.some((o) => o.day === d)
        ? taken(d)
        : undefined;
  const amountError = (text: string) =>
    parseValue(text, locale) === null
      ? t("networth.form.amountInvalid")
      : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = { day: dayError(day), amount: amountError(amount) };
    setErrors(found);
    const parsed = parseValue(amount, locale);
    if (found.day || found.amount || parsed === null) return;
    try {
      await update.mutateAsync({
        itemId: item.id,
        valueId: value.id,
        value: { day, amount: parsed },
      });
      onDone(true);
    } catch (err) {
      // The day got a value elsewhere since the list was read: said where it is chosen.
      if (isApiError(err) && err.status === 409) setErrors({ day: taken(day) });
      else setErrors({ other: errorMessage(err, t) });
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        // Esc leaves the row's edit, not the dialog.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone(false);
        }
      }}
      className="flex flex-col gap-2 px-1 py-2"
    >
      <div className="flex flex-wrap items-start gap-2">
        <div className="w-full sm:w-44">
          <Input
            type="date"
            className="w-full"
            label={t("networth.update.date")}
            max={max}
            error={errors.day}
            value={day}
            onChange={(e) => {
              setDay(e.target.value);
              setErrors((x) => ({ ...x, day: undefined }));
            }}
            onBlur={() => setErrors((x) => ({ ...x, day: dayError(day) }))}
          />
        </div>
        <div className="min-w-0 flex-1">
          <AmountInput
            ref={amountRef}
            label={amountLabel}
            currency={item.currency}
            error={errors.amount}
            value={amount}
            onChange={(next) => {
              setAmount(next);
              setErrors((x) => ({ ...x, amount: undefined }));
            }}
            onBlur={() =>
              setErrors((x) => ({
                ...x,
                amount: amount.trim() ? amountError(amount) : undefined,
              }))
            }
          />
        </div>
      </div>
      {errors.other && (
        <Alert tone="danger" role="alert">
          {errors.other}
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={update.isPending}
          onClick={() => onDone(false)}
        >
          {t("networth.form.cancel")}
        </Button>
        <Button size="sm" type="submit" loading={update.isPending}>
          {t("networth.form.save")}
        </Button>
      </div>
    </form>
  );
}
