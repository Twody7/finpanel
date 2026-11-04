import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button, Spinner } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useRules, type PlannedBill, type Txn } from "../api";
import { RememberDialog, type RememberMode } from "../RememberDialog";
import { formatSchedule } from "../rules/schedule";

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
  /** Called with the chosen bill, before the rule dialog opens on top. */
  onChoose?: (b: PlannedBill) => void;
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
  onChoose,
  onLinked,
}: Props) {
  const { t, i18n } = useTranslation();
  const householdLocale = useLocale();
  const words = displayLocale(i18n.language, householdLocale);
  const rules = useRules();
  const [picked, setPicked] = useState<{
    mode: RememberMode;
    n: number;
  } | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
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

  // An entry a rule categorised links into that rule, never beside it. Until the rules are
  // read, the pick waits; if they fail, or no longer hold the rule, nothing opens.
  const ruleId = row.triage_source === "rule" ? row.rule?.id : undefined;
  const [waiting, setWaiting] = useState<PlannedBill | null>(null);
  const rule = ruleId ? rules.data?.find((r) => r.id === ruleId) : undefined;
  const settled = !rules.isFetching && !rules.isPending;
  const ruleUnavailable = !!waiting && settled && (rules.isError || !rule);
  const openRule = (mode: RememberMode) =>
    setPicked((p) => ({ mode, n: (p?.n ?? 0) + 1 }));
  useEffect(() => {
    if (!waiting || !rule || !settled) return;
    setWaiting(null);
    openRule({ kind: "merge", bill: waiting, rule, row });
    // openRule is stable in effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, rule, settled]);

  function choose(bill: PlannedBill) {
    onChoose?.(bill);
    if (ruleId) setWaiting(bill);
    else {
      setWaiting(null);
      openRule({ kind: "link", bill, row });
    }
  }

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
                const busy = waiting?.id === bill.id && !ruleUnavailable;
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
                      onClick={() => choose(bill)}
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
          {ruleUnavailable && (
            <Alert
              tone="danger"
              role="alert"
              title={t("plan.link.ruleError")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void rules.refetch()}
                >
                  {t("common.retry")}
                </Button>
              }
            >
              {rules.isError
                ? `${errorMessage(rules.error, t)} ${t("plan.link.ruleErrorHint")}`
                : t("plan.link.ruleErrorHint")}
            </Alert>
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
          onClose={() => {
            const bill =
              picked.mode.kind === "link" || picked.mode.kind === "merge"
                ? picked.mode.bill
                : null;
            setPicked(null);
            if (bill) setMarked(bill.id);
          }}
        />
      )}
    </>
  );
}
