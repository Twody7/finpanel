import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Button, Spinner } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { PlannedBill, Txn } from "../api";
import { RememberDialog } from "../RememberDialog";
import { RuleUnavailableAlert } from "../RuleUnavailableAlert";
import { formatSchedule } from "../rules/schedule";
import { useMergeRule } from "../useMergeRule";

const ROW =
  "flex min-h-12 w-full items-baseline gap-x-3 px-3 py-2 text-left first:rounded-t-md last:rounded-b-md";
const BOX =
  "scroll-visible max-h-[22.5rem] overflow-y-auto rounded-md border border-border";

type Props = {
  open: boolean;
  onClose: () => void;
  bills: PlannedBill[];
  /** The entry being linked: fixed, so it decides link or merge for every bill. */
  row: Txn;
  /** YYYY-MM: the month the entry is listed in. */
  month: string;
  /** Called once the link is saved, as this closes. */
  onLinked?: () => void;
};

/**
 * Which recurring bill an Expenses entry settles. Choosing one opens the rule dialog on top
 * (`link`, or `merge` when a rule already categorised the entry): Cancel comes back here with
 * that bill marked, Save closes both (UX review §6).
 */
export function ChooseBillDialog({
  open,
  onClose,
  bills,
  row,
  month,
  onLinked,
}: Props) {
  const { t, i18n } = useTranslation();
  const householdLocale = useLocale();
  const words = displayLocale(i18n.language, householdLocale);
  // An entry a rule categorised links into that rule, never beside it.
  const merge = useMergeRule();
  const { picked, marked } = merge;
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  // The first bill takes focus on open; a bill come back to, after.
  useEffect(() => {
    if (open && bills[0]) buttons.current.get(bills[0].id)?.focus();
    // Only on open: the list never changes under the pointer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!picked && marked) buttons.current.get(marked)?.focus();
  }, [picked, marked]);

  const date = new Intl.DateTimeFormat(words, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${row.effective_date}T00:00:00Z`));
  const context = [
    date,
    row.description,
    formatMoney(row.amount, row.currency, householdLocale, {
      signDisplay: "exceptZero",
    }),
  ].join(" · ");

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        size="md"
        title={t("expenses.chooseBill.title")}
      >
        <div className="flex flex-col gap-4">
          <p className="truncate text-sm text-text" title={context}>
            {context}
          </p>
          <div className={BOX}>
            <ul
              aria-label={t("expenses.chooseBill.listLabel")}
              className="divide-y divide-border"
            >
              {bills.map((bill) => {
                const current = marked === bill.id;
                const busy = merge.waitingFor === bill.id;
                return (
                  <li key={bill.id}>
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) buttons.current.set(bill.id, el);
                        else buttons.current.delete(bill.id);
                      }}
                      aria-current={current ? "true" : undefined}
                      aria-busy={busy ? "true" : undefined}
                      onClick={() => merge.choose(bill, row, bill.id)}
                      className={`${ROW} ${current ? "bg-primary-subtle shadow-[inset_3px_0_0_rgb(var(--primary))]" : "hover:bg-surface-subtle"}`}
                    >
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium text-text">
                          {bill.label}
                        </span>
                        <span className="truncate text-xs text-text-muted">
                          {formatSchedule(bill.schedule, words, t)}
                        </span>
                      </span>
                      <span className="text-sm tabular-nums text-text">
                        {busy && (
                          <Spinner className="mr-2 inline h-4 w-4 align-[-0.125em] text-text-muted" />
                        )}
                        {/* A plan figure, not a transaction amount: Hide amounts blurs it. */}
                        <Sensitive>
                          {formatMoney(bill.amount, bill.currency, words)}
                        </Sensitive>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {merge.unavailable && (
            <RuleUnavailableAlert error={merge.error} onRetry={merge.retry} />
          )}
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      </Dialog>
      {picked && (
        <RememberDialog
          key={picked.n}
          open
          month={month}
          mode={picked.mode}
          onLinked={() => {
            onLinked?.();
            onClose();
          }}
          onClose={merge.back}
        />
      )}
    </>
  );
}
