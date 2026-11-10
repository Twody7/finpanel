import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import {
  MONTHLY_DRAFT,
  sameSchedule,
  scheduleError,
  toDraft,
  toSchedule,
  type ScheduleDraft,
} from "@/features/expenses/rules/schedule";
import { ScheduleFields } from "@/features/expenses/rules/ScheduleFields";
import { useRuleMutations } from "@/features/expenses/rules/useRuleMutations";
import {
  useCreatePlannedBill,
  useUpdatePlannedBill,
  type PlannedBillPatch,
} from "@/features/expenses/api";
import { errorMessage } from "@/shared/api/errorMessage";
import { toUnits } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { useToast } from "@/shared/ui/Toast";
import { planKeys, type PlanSettings } from "./api";
import { linkSentence } from "@/shared/linkSentence";
import { lineName } from "./lineName";
import { AMOUNT, trim2 } from "./planState";

export type Expectation = PlanSettings["expectations"][number];

const validAmount = (v: string) => AMOUNT.test(v) && toUnits(v) > 0n;
const SCHEDULE_ID = "recurring-bill-schedule";

/**
 * Add a recurring bill by hand, edit one (name, amount, schedule), or edit the schedule of a
 * bill that comes from a rule. Only what changed is sent. The form mounts while open, so it
 * always starts from the bill given.
 */
export function RecurringBillDialog({
  open,
  ...rest
}: {
  open: boolean;
  onClose: () => void;
  /** The bill being edited; absent when adding. */
  bill?: Expectation;
  currency: string;
}) {
  if (!open) return null;
  return <BillForm {...rest} />;
}

function BillForm({
  onClose,
  bill,
  currency,
}: {
  onClose: () => void;
  bill?: Expectation;
  currency: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const create = useCreatePlannedBill();
  const update = useUpdatePlannedBill();
  const rules = useRuleMutations();
  const nameRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // A bill from a rule: its name and amount belong to the rule, only the schedule is ours.
  const fromRule = !!bill && !bill.planned;
  const [label, setLabel] = useState(bill?.label ?? "");
  const [amount, setAmount] = useState(
    bill?.planned_amount ? trim2(bill.planned_amount) : "",
  );
  const [draft, setDraft] = useState<ScheduleDraft>(
    bill ? toDraft(bill.schedule) : MONTHLY_DRAFT,
  );
  const [errors, setErrors] = useState<{
    label?: string;
    amount?: string;
    month?: string;
  }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);
  const pending =
    create.isPending || update.isPending || rules.update.isPending;

  // The plan's settings hold the bills too, so a change here refreshes them.
  const refreshPlan = () => qc.invalidateQueries({ queryKey: planKeys.all });
  const nameError = (v: string) =>
    v.trim() ? undefined : t("plan.bill.nameRequired");
  const amountError = (v: string) =>
    validAmount(v.trim()) ? undefined : t("plan.bill.amountInvalid");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    const value = amount.trim();
    const schedule = toSchedule(draft);
    const next = {
      label: fromRule ? undefined : nameError(name),
      amount: fromRule ? undefined : amountError(value),
      month: schedule ? undefined : scheduleError(draft, t),
    };
    setErrors(next);
    if (next.label) return nameRef.current?.focus();
    if (next.amount) return amountRef.current?.focus();
    if (!schedule) {
      formRef.current
        ?.querySelector<HTMLElement>(
          `[aria-labelledby="${SCHEDULE_ID}-due"] button:not([tabindex="-1"])`,
        )
        ?.focus();
      return;
    }
    setFailure(null);
    try {
      const scheduleChanged = !bill || !sameSchedule(schedule, bill.schedule);
      if (!bill) {
        await create.mutateAsync({ label: name, amount: value, schedule });
      } else if (fromRule) {
        if (scheduleChanged) {
          await rules.update.mutateAsync({
            id: bill.rule_id,
            patch: { schedule, apply: false },
          });
          await refreshPlan();
        }
      } else {
        const patch: PlannedBillPatch = {};
        if (name !== bill.label) patch.label = name;
        if (toUnits(value) !== toUnits(bill.planned_amount ?? "0"))
          patch.amount = value;
        if (scheduleChanged) patch.schedule = schedule;
        if (Object.keys(patch).length)
          await update.mutateAsync({ id: bill.rule_id, patch });
      }
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  };

  const remove = async () => {
    if (!bill) return;
    setDeleteFailure(null);
    try {
      await rules.remove.mutateAsync(bill.rule_id);
      await refreshPlan();
      toast.push({
        kind: "success",
        message: t("plan.bill.deleted", { name: bill.label }),
      });
      setConfirming(false);
      onClose();
      // The row is gone, so focus goes to the card's heading.
      const heading = document.getElementById("plan-expected-title");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus();
    } catch (err) {
      setDeleteFailure(errorMessage(err, t));
    }
  };

  return (
    <>
      <Dialog
        open
        size="md"
        onClose={onClose}
        closeDisabled={pending}
        initialFocus={fromRule ? undefined : nameRef}
        title={t(bill ? "plan.bill.editTitle" : "plan.bill.addTitle")}
      >
        <form
          ref={formRef}
          onSubmit={(e) => void submit(e)}
          noValidate
          className="flex flex-col gap-4"
        >
          {fromRule && bill ? (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium text-text">
                {t("plan.bill.name")}
              </span>
              <span className="text-sm text-text">
                {lineName(bill, locale, t)}
              </span>
              <span className="text-xs text-text-muted">
                {linkSentence(t("plan.bill.setByRule"), (text) => (
                  <AppLink to="/expenses/rules" className="link">
                    {text}
                  </AppLink>
                ))}
              </span>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <Input
                ref={nameRef}
                label={t("plan.bill.name")}
                error={errors.label}
                value={label}
                maxLength={80}
                autoComplete="off"
                onChange={(e) => {
                  setLabel(e.target.value);
                  if (errors.label && !nameError(e.target.value))
                    setErrors((x) => ({ ...x, label: undefined }));
                }}
                onBlur={() =>
                  setErrors((x) => ({ ...x, label: nameError(label) }))
                }
              />
              <Input
                ref={amountRef}
                label={t("plan.bill.amount", { currency })}
                hint={t("plan.bill.amountHint")}
                error={errors.amount}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  if (errors.amount && validAmount(e.target.value.trim()))
                    setErrors((x) => ({ ...x, amount: undefined }));
                }}
                onBlur={() =>
                  setErrors((x) => ({
                    ...x,
                    amount: amount.trim() ? amountError(amount) : x.amount,
                  }))
                }
              />
            </div>
          )}
          <ScheduleFields
            idPrefix={SCHEDULE_ID}
            value={draft}
            onChange={(d) => {
              setDraft(d);
              if (errors.month && toSchedule(d))
                setErrors((x) => ({ ...x, month: undefined }));
            }}
            error={errors.month}
          />
          {failure && (
            <Alert tone="danger" role="alert">
              {failure}
            </Alert>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {bill && !fromRule && (
              <Button
                variant="secondary"
                className="mr-auto"
                icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                disabled={pending}
                onClick={() => setConfirming(true)}
              >
                {t("plan.bill.delete")}
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={pending}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={pending}>
              {t(bill ? "common.save" : "plan.bill.add")}
            </Button>
          </div>
        </form>
      </Dialog>
      {bill && (
        <ConfirmDialog
          open={confirming}
          title={t("plan.bill.deleteTitle", { name: bill.label })}
          body={t("plan.bill.deleteBody")}
          confirmLabel={t("plan.bill.deleteConfirm")}
          loading={rules.remove.isPending}
          error={deleteFailure}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
