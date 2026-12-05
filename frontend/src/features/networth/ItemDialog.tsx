import { useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { CURRENCIES } from "@/shared/currencies";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { useToast } from "@/shared/ui/Toast";
import { useAddItem, useUpdateItem, type Item, type ItemKind } from "./api";
import { KINDS, parseValue, SIDES, today, validDay, type Side } from "./items";
import { Segmented } from "./Segmented";

const FALLBACK_CURRENCY = "EUR";
const NAME_MAX = 80;

/**
 * Add an asset or a debt, or edit one (`item`): its kind, its name and, for an asset,
 * whether it counts as liquid. Its side, currency, start date and value are set once,
 * here on Add; a value changes through Update value and Value history.
 */
export function ItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item?: Item;
  onClose: () => void;
  /** An edit's saved item, before `onClose`: a view shows it until the list reads again. */
  onSaved?: (item: Item) => void;
}) {
  return item ? (
    <EditItemDialog item={item} onClose={onClose} onSaved={onSaved} />
  ) : (
    <AddItemDialog onClose={onClose} />
  );
}

type AddErrors = { name?: string; since?: string; value?: string };

function AddItemDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const toast = useToast();
  const add = useAddItem();
  const household = useHousehold();
  const base = household.data?.base_currency || FALLBACK_CURRENCY;
  const max = today();
  const nameRef = useRef<HTMLInputElement>(null);

  const [side, setSide] = useState<Side>("owned");
  const [kind, setKind] = useState<ItemKind>(KINDS.owned[0]!);
  const [name, setName] = useState("");
  const [since, setSince] = useState(max);
  const [value, setValue] = useState("");
  // Follows the base currency until one is picked: the household may load after the dialog.
  const [picked, setPicked] = useState<string>();
  const currency = picked ?? base;
  const [liquid, setLiquid] = useState(false);
  const [errors, setErrors] = useState<AddErrors>({});

  const currencies = useMemo(
    () => [base, ...CURRENCIES.filter((c) => c !== base)],
    [base],
  );
  const owned = side === "owned";
  const clear = (field: keyof AddErrors) =>
    setErrors((e) => ({ ...e, [field]: undefined }));
  const sinceError = (day: string) =>
    validDay(day, max) ? undefined : t("networth.form.dateMax");
  const valueError = (text: string) =>
    parseValue(text, locale) === null
      ? t("networth.form.amountInvalid")
      : undefined;

  function chooseSide(next: Side) {
    if (next === side) return;
    setSide(next);
    setKind(KINDS[next][0]!);
    setLiquid(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found: AddErrors = {
      name: name.trim() ? undefined : t("networth.form.nameRequired"),
      since: sinceError(since),
      value: valueError(value),
    };
    setErrors(found);
    const amount = parseValue(value, locale);
    if (found.name || found.since || found.value || amount === null) return;
    try {
      const saved = await add.mutateAsync({
        name: name.trim(),
        kind,
        currency,
        liquid: owned && liquid,
        value: amount,
        since,
      });
      toast.push({
        kind: "success",
        message: t("networth.items.added", { name: saved.name }),
      });
      onClose();
    } catch {
      // Shown in the dialog, from the mutation's error.
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={add.isPending}
      initialFocus={nameRef}
      title={t("networth.form.addTitle")}
    >
      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex flex-col gap-4"
      >
        <Segmented
          label={t("networth.form.type")}
          value={side}
          onChange={chooseSide}
          options={SIDES.map((s) => ({
            value: s,
            label: t(`networth.form.${s}`),
          }))}
        />
        <KindField side={side} value={kind} onChange={setKind} />
        <Input
          ref={nameRef}
          label={t("networth.form.name")}
          maxLength={NAME_MAX}
          autoComplete="off"
          error={errors.name}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            clear("name");
          }}
        />
        <Input
          type="date"
          className="w-full sm:w-48"
          label={t(
            owned ? "networth.form.ownedSince" : "networth.form.owedSince",
          )}
          max={max}
          error={errors.since}
          value={since}
          onChange={(e) => {
            setSince(e.target.value);
            clear("since");
          }}
          onBlur={() => setErrors((x) => ({ ...x, since: sinceError(since) }))}
        />
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <Input
              className="w-full text-right tabular-nums"
              label={t(
                owned ? "networth.form.value" : "networth.form.amountOwed",
              )}
              inputMode="decimal"
              autoComplete="off"
              hint={t("networth.form.valueHint")}
              error={errors.value}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                clear("value");
              }}
              // An empty field is no error until Add: leaving it is no attempt to save.
              onBlur={() =>
                setErrors((x) => ({
                  ...x,
                  value: value.trim() ? valueError(value) : undefined,
                }))
              }
            />
          </div>
          {/* Codes alone: the field is narrow, and the amount beside it says what it is. */}
          <Select
            className="w-28"
            label={t("networth.form.currency")}
            value={currency}
            onChange={(e) => setPicked(e.target.value)}
            options={currencies.map((c) => ({ value: c, label: c }))}
          />
        </div>
        {owned && (
          <Switch
            checked={liquid}
            onChange={setLiquid}
            label={t("networth.form.liquid")}
            description={t("networth.form.liquidHint")}
          />
        )}
        {add.isError && (
          <Alert tone="danger" role="alert">
            {errorMessage(add.error, t)}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={add.isPending}
          >
            {t("networth.form.cancel")}
          </Button>
          <Button type="submit" loading={add.isPending}>
            {t("networth.form.add")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item: Item;
  onClose: () => void;
  onSaved?: (item: Item) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const update = useUpdateItem();
  const nameRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<ItemKind>(item.kind);
  const [name, setName] = useState(item.name);
  const [liquid, setLiquid] = useState(item.liquid);
  const [nameError, setNameError] = useState<string>();
  const owned = item.side === "owned";

  // Only what changed is sent; Save waits for a change.
  const patch = {
    ...(name.trim() !== item.name ? { name: name.trim() } : {}),
    ...(kind !== item.kind ? { kind } : {}),
    ...(owned && liquid !== item.liquid ? { liquid } : {}),
  };
  const changed = Object.keys(patch).length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setNameError(t("networth.form.nameRequired"));
      return;
    }
    if (!changed) return;
    try {
      const saved = await update.mutateAsync({ id: item.id, patch });
      toast.push({
        kind: "success",
        message: t("networth.items.updated", { name: saved.name }),
      });
      onSaved?.(saved);
      onClose();
    } catch {
      // Shown in the dialog, from the mutation's error.
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={update.isPending}
      initialFocus={nameRef}
      title={t("networth.form.editTitle", { name: item.name })}
    >
      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex flex-col gap-4"
      >
        <KindField side={item.side} value={kind} onChange={setKind} />
        <Input
          ref={nameRef}
          label={t("networth.form.name")}
          maxLength={NAME_MAX}
          autoComplete="off"
          error={nameError}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(undefined);
          }}
        />
        {owned && (
          <Switch
            checked={liquid}
            onChange={setLiquid}
            label={t("networth.form.liquid")}
            description={t("networth.form.liquidHint")}
          />
        )}
        {update.isError && (
          <Alert tone="danger" role="alert">
            {errorMessage(update.error, t)}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={update.isPending}
          >
            {t("networth.form.cancel")}
          </Button>
          <Button type="submit" disabled={!changed} loading={update.isPending}>
            {t("networth.form.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The kinds of one side: three, in the list's order. */
function KindField({
  side,
  value,
  onChange,
}: {
  side: Side;
  value: ItemKind;
  onChange: (kind: ItemKind) => void;
}) {
  const { t } = useTranslation();
  return (
    <Segmented
      label={t("networth.form.kind")}
      value={value}
      onChange={onChange}
      options={KINDS[side].map((k) => ({
        value: k,
        label: t(`networth.kind.${k}`),
      }))}
    />
  );
}
