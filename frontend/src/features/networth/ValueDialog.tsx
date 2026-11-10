import { forwardRef, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { useToast } from "@/shared/ui/Toast";
import {
  useAddValue,
  useUpdateValue,
  useValues,
  type Item,
  type Value,
} from "./api";
import { fullDay, parseValue, today, validDay } from "./items";

type Errors = { day?: string; amount?: string };

/**
 * Update value (a thing owned) or Update amount (a debt): what it was worth, or what was owed,
 * on a day, today unless changed. A day that has a value already gets this one in its place
 * (the hint under the date says what it replaces): never a "day taken" dead end.
 */
export function ValueDialog({
  item,
  onClose,
}: {
  item: Item;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [hidden] = useHideAmounts();
  const toast = useToast();
  const values = useValues(item.id);
  const add = useAddValue();
  const update = useUpdateValue();
  const amountRef = useRef<HTMLInputElement>(null);
  const max = today();
  const [day, setDay] = useState(max);
  const [amount, setAmount] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string>();
  const busy = add.isPending || update.isPending;
  const owned = item.side === "owned";

  // Hints are plain text: under Hide amounts they say "hidden" in place of the figure.
  const money = (a: string) =>
    hidden ? t("common.amountHidden") : formatMoney(a, item.currency, locale);
  const replaced = values.data?.find((v) => v.day === day);

  const dayError = (d: string) =>
    validDay(d, max) ? undefined : t("networth.form.dateMax");
  const amountError = (text: string) =>
    parseValue(text, locale) === null
      ? t("networth.form.amountInvalid")
      : undefined;

  async function save(value: { day: string; amount: string }, on?: Value) {
    if (on)
      await update.mutateAsync({ itemId: item.id, valueId: on.id, value });
    else await add.mutateAsync({ itemId: item.id, value });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = { day: dayError(day), amount: amountError(amount) };
    setErrors(found);
    const parsed = parseValue(amount, locale);
    if (found.day || found.amount || parsed === null) return;
    setFailure(undefined);
    const value = { day, amount: parsed };
    try {
      // Read once the values are in, so a quick Update still replaces the day's value.
      const list = values.data ?? (await values.refetch()).data ?? [];
      try {
        await save(
          value,
          list.find((v) => v.day === day),
        );
      } catch (err) {
        // The day got a value elsewhere since the list was read: replace that one.
        if (!isApiError(err) || err.status !== 409) throw err;
        const fresh = (await values.refetch()).data ?? [];
        const taken = fresh.find((v) => v.day === day);
        if (!taken) throw err;
        await save(value, taken);
      }
      toast.push({
        kind: "success",
        message: t("networth.items.updated", { name: item.name }),
      });
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={amountRef}
      title={t("networth.update.title", { name: item.name })}
    >
      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex flex-col gap-4"
      >
        <Input
          type="date"
          className="w-full sm:w-48"
          label={t("networth.update.date")}
          max={max}
          error={errors.day}
          hint={
            replaced
              ? t("networth.update.replaces", {
                  amount: money(replaced.amount),
                  day: fullDay(replaced.day, vocab),
                })
              : undefined
          }
          value={day}
          onChange={(e) => {
            setDay(e.target.value);
            setErrors((x) => ({ ...x, day: undefined }));
          }}
          onBlur={() => setErrors((x) => ({ ...x, day: dayError(day) }))}
        />
        <AmountInput
          ref={amountRef}
          label={t(owned ? "networth.form.value" : "networth.form.amountOwed")}
          currency={item.currency}
          hint={t("networth.update.last", {
            amount: money(item.value),
            day: fullDay(item.value_day, vocab),
          })}
          error={errors.amount}
          value={amount}
          onChange={(next) => {
            setAmount(next);
            setErrors((x) => ({ ...x, amount: undefined }));
          }}
          // An empty field is no error until Update: leaving it is no attempt to save.
          onBlur={() =>
            setErrors((x) => ({
              ...x,
              amount: amount.trim() ? amountError(amount) : undefined,
            }))
          }
        />
        {failure && (
          <Alert tone="danger" role="alert">
            {failure}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            {t("networth.form.cancel")}
          </Button>
          <Button type="submit" loading={busy}>
            {t("networth.update.submit")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** An amount with its currency's code inside the field's right edge, as a static suffix. */
export const AmountInput = forwardRef<
  HTMLInputElement,
  {
    label: string;
    currency: string;
    hint?: string;
    error?: string;
    value: string;
    onChange: (value: string) => void;
    onBlur: () => void;
    className?: string;
  }
>(function AmountInput(
  {
    label,
    currency,
    hint,
    error,
    value,
    onChange,
    onBlur,
    className = "w-full",
  },
  ref,
) {
  return (
    <Input
      ref={ref}
      className={`${className} pr-14 text-right tabular-nums`}
      label={label}
      inputMode="decimal"
      autoComplete="off"
      hint={hint}
      error={error}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      endAdornment={
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-text-muted"
        >
          {currency}
        </span>
      }
    />
  );
});
