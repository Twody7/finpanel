import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories } from "@/features/categories/useCategories";
import {
  useLinkCandidates,
  useRules,
  type PlannedBill,
  type Txn,
} from "@/features/expenses/api";
import {
  RememberDialog,
  type RememberMode,
} from "@/features/expenses/RememberDialog";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button, Spinner } from "@/shared/ui/Button";
import { Delayed } from "@/shared/ui/Delayed";
import { Dialog } from "@/shared/ui/Dialog";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useMoney, withAmount } from "./money";

const ROW =
  "grid min-h-12 w-full grid-cols-[3.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 px-3 py-2 text-left";
// The box clips its rows' fills to its corners, and ends mid-row so it shows there's more.
const BOX =
  "scroll-visible max-h-[22.5rem] overflow-y-auto rounded-md border border-border";

type Props = {
  open: boolean;
  onClose: () => void;
  bill: PlannedBill;
  /** YYYY-MM: the month whose payments are offered. */
  month: string;
  /** Called once a payment is linked, as this closes. */
  onLinked?: () => void;
};

/**
 * The month's booked money out, closest to the bill's estimate first (the server ranks it).
 * Choosing a payment opens the rule dialog on top of this one, to link it: Cancel comes back
 * here with that payment marked, Save closes both (UX review §5).
 */
export function LinkPaymentDialog({
  open,
  onClose,
  bill,
  month,
  onLinked,
}: Props) {
  const { t } = useTranslation();
  const householdLocale = useLocale();
  const { money, locale: words } = useMoney(bill.currency);
  const candidates = useLinkCandidates(open ? bill.id : null, month);
  // The full rule a merge edits: read now, so it is there when a payment is chosen.
  const rules = useRules();
  const categories = useCategories().data ?? [];
  const [picked, setPicked] = useState<{
    mode: RememberMode;
    n: number;
  } | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const rows = candidates.data;

  // The first payment takes focus once the list is there; a payment come back to, after.
  const focusedFirst = useRef(false);
  useEffect(() => {
    if (!open || !rows?.length || focusedFirst.current) return;
    focusedFirst.current = true;
    const first = rows[0];
    if (first) rowRefs.current.get(first.id)?.focus();
  }, [open, rows]);
  useEffect(() => {
    if (!picked && marked) rowRefs.current.get(marked)?.focus();
  }, [picked, marked]);

  const [year, mm] = month.split("-").map(Number);
  const monthName = new Intl.DateTimeFormat(words, {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year ?? 1970, (mm ?? 1) - 1, 1)));
  const day = new Intl.DateTimeFormat(words, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

  const openRule = (mode: RememberMode) =>
    setPicked((p) => ({ mode, n: (p?.n ?? 0) + 1 }));
  // A payment a rule categorised links into that rule, never beside it: linking it as a new
  // rule would leave two rules on the same entries. Until the rules are read, the pick waits.
  const ruleOf = (row: Txn) =>
    row.triage_source === "rule" ? row.rule?.id : undefined;
  const [waiting, setWaiting] = useState<Txn | null>(null);
  const waitingRule = waiting
    ? rules.data?.find((r) => r.id === ruleOf(waiting))
    : undefined;
  const rulesSettled = !rules.isFetching && !rules.isPending;
  // The rules failed to load, or no longer hold the rule (changed in another tab).
  const ruleUnavailable =
    !!waiting && rulesSettled && (rules.isError || !waitingRule);
  useEffect(() => {
    if (!waiting || !waitingRule || !rulesSettled) return;
    setWaiting(null);
    openRule({ kind: "merge", bill, rule: waitingRule, row: waiting });
    // openRule and bill are fixed for this pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, waitingRule, rulesSettled]);

  function pick(row: Txn) {
    if (ruleOf(row)) setWaiting(row);
    else {
      setWaiting(null);
      openRule({ kind: "link", bill, row });
    }
  }

  const categoryOf = (row: Txn) => {
    const c =
      row.classification === "categorised"
        ? categories.find((x) => x.id === row.category_id)
        : undefined;
    return c ? `${c.emoji} ${c.name}` : t("expenses.views.triage");
  };

  const listLabel = t("plan.link.listLabel", { month: monthName });
  let body;
  if (candidates.isError) {
    body = (
      <Alert
        tone="danger"
        role="alert"
        title={t("plan.link.loadError", { month: monthName })}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void candidates.refetch()}
          >
            {t("common.retry")}
          </Button>
        }
      >
        {errorMessage(candidates.error, t)}
      </Alert>
    );
  } else if (!rows) {
    body = (
      <Delayed>
        <div className={BOX}>
          <ul
            aria-label={listLabel}
            aria-busy="true"
            className="divide-y divide-border"
          >
            {Array.from({ length: 5 }, (_, i) => (
              <li key={i} className={ROW}>
                <Skeleton className="h-4 w-10" />
                <span className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-3 w-24" />
                </span>
                <Skeleton className="h-4 w-16" />
              </li>
            ))}
          </ul>
        </div>
      </Delayed>
    );
  } else if (rows.length === 0) {
    body = (
      <div className={`${BOX} flex flex-col items-center gap-1 px-3 py-8`}>
        <p className="text-sm text-text">
          {t("plan.link.empty", { month: monthName })}
        </p>
        <p className="text-sm text-text-muted">{t("plan.link.emptyHint")}</p>
      </div>
    );
  } else {
    body = (
      <div className={BOX}>
        <ul aria-label={listLabel} className="divide-y divide-border">
          {rows.map((row) => {
            const current = marked === row.id;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  ref={(el) => {
                    if (el) rowRefs.current.set(row.id, el);
                    else rowRefs.current.delete(row.id);
                  }}
                  aria-current={current ? "true" : undefined}
                  aria-busy={
                    waiting?.id === row.id && !ruleUnavailable
                      ? "true"
                      : undefined
                  }
                  onClick={() => pick(row)}
                  className={`${ROW} ${current ? "bg-primary-subtle shadow-[inset_3px_0_0_rgb(var(--primary))]" : "hover:bg-surface-subtle"}`}
                >
                  <span className="text-sm tabular-nums text-text">
                    {day.format(new Date(`${row.effective_date}T00:00:00Z`))}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span
                      className="truncate text-sm text-text"
                      title={row.description}
                    >
                      {row.description}
                    </span>
                    <span className="truncate text-xs text-text-muted">
                      {categoryOf(row)}
                    </span>
                  </span>
                  <span className="text-right text-sm tabular-nums text-text">
                    {waiting?.id === row.id && !ruleUnavailable && (
                      <Spinner className="mr-2 inline h-4 w-4 align-[-0.125em] text-text-muted" />
                    )}
                    {formatMoney(row.amount, row.currency, householdLocale, {
                      signDisplay: "exceptZero",
                    })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        size="md"
        title={t("plan.link.title", { name: bill.label })}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">
            {withAmount(t, "plan.link.intro", money(bill.amount), {
              month: monthName,
            })}
          </p>
          {body}
          {/* Below the list, so nothing moves under the pointer that picked. */}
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
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-text-muted">
              {t("plan.link.notListed")}
            </p>
            <Button
              variant="secondary"
              className="self-end sm:self-auto"
              onClick={onClose}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      </Dialog>
      {/* Stacked on top, the same size and place: it covers the list exactly. */}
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
            const row =
              picked.mode.kind === "link" || picked.mode.kind === "merge"
                ? picked.mode.row
                : null;
            setPicked(null);
            if (row) setMarked(row.id);
          }}
        />
      )}
    </>
  );
}
