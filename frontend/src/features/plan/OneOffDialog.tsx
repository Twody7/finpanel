import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { errorMessage } from "@/shared/api/errorMessage";
import { toUnits } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import {
  useAddOneOff,
  useUpdateOneOff,
  type OneOff,
  type OneOffPatch,
} from "./api";
import { AMOUNT, trim2 } from "./planState";

/** Add a one-off amount, or edit one (only what changed is sent). Mount it while open. */
export function OneOffDialog({
  month,
  oneOff,
  categories,
  onClose,
}: {
  month: string;
  /** The one-off being edited; absent when adding. */
  oneOff?: OneOff;
  /** Expense categories to choose from. */
  categories: Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const add = useAddOneOff(month);
  const update = useUpdateOneOff(month);
  const nameRef = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState(oneOff?.label ?? "");
  const [amount, setAmount] = useState(oneOff ? trim2(oneOff.amount) : "");
  const [category, setCategory] = useState(oneOff?.category_id ?? "");
  const [errors, setErrors] = useState<{ label?: string; amount?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const pending = add.isPending || update.isPending;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    const value = amount.trim();
    const next = {
      label: name ? undefined : t("plan.oneOffs.nameRequired"),
      amount:
        AMOUNT.test(value) && toUnits(value) > 0n
          ? undefined
          : t("plan.oneOffs.amountInvalid"),
    };
    setErrors(next);
    if (next.label || next.amount) return;
    setFailure(null);
    try {
      if (oneOff) {
        const body: OneOffPatch = { clear_category: false };
        if (name !== oneOff.label) body.label = name;
        if (toUnits(value) !== toUnits(oneOff.amount)) body.amount = value;
        if (category !== (oneOff.category_id ?? "")) {
          if (category) body.category_id = category;
          else body.clear_category = true;
        }
        await update.mutateAsync({ id: oneOff.id, body });
      } else {
        await add.mutateAsync({
          label: name,
          amount: value,
          category_id: category || null,
        });
      }
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  };

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={pending}
      initialFocus={nameRef}
      title={t(oneOff ? "plan.oneOffs.editTitle" : "plan.oneOffs.addTitle")}
    >
      <form
        onSubmit={(e) => void submit(e)}
        noValidate
        className="flex flex-col gap-4"
      >
        <Input
          ref={nameRef}
          label={t("plan.oneOffs.name")}
          hint={t("plan.oneOffs.nameHint")}
          error={errors.label}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          autoComplete="off"
        />
        <Input
          label={t("plan.oneOffs.amount")}
          hint={t("plan.oneOffs.amountHint")}
          error={errors.amount}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Select
          label={t("plan.oneOffs.category")}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          options={[
            { value: "", label: t("plan.oneOffs.noCategory") },
            ...categories.map((c) => ({
              value: c.id,
              label: `${c.emoji} ${c.name}`,
            })),
          ]}
        />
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
            {t(oneOff ? "common.save" : "plan.oneOffs.addAction")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
