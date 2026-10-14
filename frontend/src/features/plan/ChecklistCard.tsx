import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  Circle,
  MinusCircle,
  type LucideIcon,
} from "lucide-react";
import { monthName } from "@/features/expenses/month";
import { errorMessage } from "@/shared/api/errorMessage";
import { abs } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Badge, type BadgeTone } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { useToast } from "@/shared/ui/Toast";
import {
  useRecordBalance,
  useSetTransferState,
  type Plan,
  type Transfer,
} from "./api";
import { CHECKLIST_TITLE_ID } from "./ids";
import { lineName } from "./lineName";
import { useMoney, withAmount } from "./money";
import { closeFrom, trimShare } from "./planState";

type SetState = "todo" | "manual" | "skipped";

const SHOWN: Record<
  Transfer["state"],
  { Icon: LucideIcon; tone: BadgeTone; icon: string }
> = {
  todo: { Icon: Circle, tone: "neutral", icon: "text-text-muted" },
  matched: { Icon: CheckCircle2, tone: "success", icon: "text-success" },
  manual: { Icon: CheckCircle2, tone: "success", icon: "text-success" },
  skipped: { Icon: MinusCircle, tone: "neutral", icon: "text-text-muted" },
};

function Line({
  transfer: x,
  plan,
  month,
  locale,
  readOnly,
}: {
  transfer: Transfer;
  plan: Plan;
  month: string;
  locale: string;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { money } = useMoney(plan.currency);
  const set = useSetTransferState(month);
  const record = useRecordBalance(month);
  const nameId = useId();
  const [pending, setPending] = useState<SetState | "record" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { Icon, tone, icon } = SHOWN[x.state];
  const id = x.id as string;

  const change = async (state: SetState) => {
    setError(null);
    setPending(state);
    try {
      await set.mutateAsync({ id, state });
      if (x.state === "matched") {
        toast.push({ kind: "info", message: t("plan.checklist.unticked") });
      }
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setPending(null);
    }
  };

  const addBalance = async () => {
    setError(null);
    setPending("record");
    try {
      await record.mutateAsync(id);
      toast.push({
        kind: "success",
        message: t("plan.checklist.recorded", { account: x.display_name }),
      });
    } catch (e) {
      setError(errorMessage(e, t));
    } finally {
      setPending(null);
    }
  };

  const busy = pending !== null;
  const action = (
    state: SetState,
    label: string,
    variant: "ghost" | "secondary",
  ) => (
    <Button
      size="sm"
      variant={variant}
      loading={pending === state}
      disabled={busy && pending !== state}
      onClick={() => void change(state)}
    >
      {label}
    </Button>
  );

  const date = x.matched
    ? new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }).format(new Date(`${x.matched.effective_date}T00:00:00Z`))
    : "";

  return (
    <li
      aria-labelledby={nameId}
      className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-3 [@container(min-width:40rem)]:grid-cols-[1.25rem_minmax(0,1.2fr)_auto_minmax(0,1.6fr)_auto]"
    >
      <Icon aria-hidden="true" className={`h-5 w-5 ${icon}`} />
      <span className="flex min-w-0 flex-col">
        <span id={nameId} className="truncate text-sm font-medium text-text">
          {x.display_name}
        </span>
        <span className="text-xs text-text-muted">
          {t(`plan.split.role.${x.role ?? "none"}`)} · {trimShare(x.share)}%
        </span>
      </span>
      <span
        className={`text-sm font-semibold tabular-nums ${
          x.state === "skipped" ? "text-text-muted" : "text-text"
        }`}
      >
        {money(x.amount)}
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [@container(min-width:40rem)]:col-span-1 [@container(min-width:40rem)]:col-start-auto">
        <Badge tone={tone}>
          {/* Still to do when the month closed: it wasn't done, and won't be. */}
          {readOnly && x.state === "todo"
            ? t("plan.checklist.state.notDone")
            : t(`plan.checklist.state.${x.state}`)}
        </Badge>
        {x.matched && (
          <span className="flex min-w-0 items-center gap-1 text-xs text-text-muted">
            <span className="truncate" title={x.matched.description}>
              {t("plan.checklist.entry", {
                date,
                account: x.matched.account_name,
                description: x.matched.description,
              })}
            </span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0">
              {money(x.matched.amount, { signDisplay: "exceptZero" })}
            </span>
          </span>
        )}
      </span>
      {!readOnly && (
        <span className="col-span-2 col-start-2 flex flex-wrap justify-end gap-2 [@container(min-width:40rem)]:col-span-1 [@container(min-width:40rem)]:col-start-auto">
          {x.state === "todo" &&
            action("skipped", t("plan.checklist.skip"), "ghost")}
          {x.state === "todo"
            ? action("manual", t("plan.checklist.markDone"), "secondary")
            : action(
                "todo",
                t(
                  x.state === "matched"
                    ? "plan.checklist.untick"
                    : "plan.checklist.undo",
                ),
                "ghost",
              )}
        </span>
      )}
      {!readOnly && x.can_record_balance && (
        <div className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-subtle px-3 py-2">
          <span className="text-sm text-text-muted">
            {t("plan.checklist.recordHint", { account: x.display_name })}
          </span>
          <Button
            size="sm"
            variant="secondary"
            loading={pending === "record"}
            disabled={busy && pending !== "record"}
            onClick={() => void addBalance()}
          >
            {withAmount(
              t,
              "plan.checklist.recordBalance",
              // What is added: the matched entry's amount, which may differ from the plan's.
              money(x.matched ? abs(x.matched.amount) : x.amount),
              { account: x.display_name },
            )}
          </Button>
        </div>
      )}
      {error && (
        <div className="col-span-full">
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        </div>
      )}
    </li>
  );
}

/**
 * Card 4: the transfers to make, ticked by hand or matched after a sync (UX spec §6). On a
 * closed month it is "Transfers", read-only: what the plan moved.
 */
export function ChecklistCard({
  plan,
  month,
  locale,
  upcoming,
  className = "",
}: {
  plan: Plan;
  month: string;
  locale: string;
  /** The current or next month: the one the done footer says when it can be closed. */
  upcoming: boolean;
  /** How the card sits in its row: h-full alone in a cell, flex-1 last in a stack. */
  className?: string;
}) {
  const { t } = useTranslation();
  const done = plan.transfers.filter((x) => x.state !== "todo").length;
  const readOnly = plan.status === "closed";
  // Counted in the plan as an estimate and still not here: moving the money now could leave
  // everyday short. Gone by itself once the last one arrives.
  const pending = readOnly
    ? []
    : plan.incomes.filter((i) => i.counted_as_estimate && !i.arrived);
  return (
    <section
      id="checklist"
      aria-labelledby={CHECKLIST_TITLE_ID}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size] ${className}`}
    >
      <SectionHeader
        titleId={CHECKLIST_TITLE_ID}
        headingTabIndex={-1}
        title={t(
          readOnly ? "plan.checklist.titleClosed" : "plan.checklist.title",
        )}
        description={
          readOnly
            ? t("plan.checklist.descriptionClosed", {
                month: monthName(month, locale),
              })
            : t("plan.checklist.description")
        }
        actions={
          <span className="text-sm text-text-muted">
            {t("plan.checklist.progress", {
              done,
              total: plan.transfers.length,
            })}
          </span>
        }
      />
      {pending.length > 0 && (
        <Alert tone="info">
          {t("plan.checklist.incomePending", {
            count: pending.length,
            labels: new Intl.ListFormat(locale, { type: "conjunction" }).format(
              pending.map((i) => lineName(i, locale, t)),
            ),
          })}
        </Alert>
      )}
      <ul className="divide-y divide-border">
        {plan.transfers.map((x) => (
          <Line
            key={x.id ?? x.account_id}
            transfer={x}
            plan={plan}
            month={month}
            locale={locale}
            readOnly={readOnly}
          />
        ))}
      </ul>
      {plan.status === "done" && (
        <p className="flex items-start gap-2 border-t border-border pt-4 text-sm text-text">
          <CheckCircle2
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-success"
          />
          <span>
            {t("plan.checklist.done")}
            {upcoming && (
              <>
                {" "}
                {t("plan.checklist.closeFrom", {
                  month: monthName(month, locale),
                  date: closeFrom(month, locale),
                })}
              </>
            )}
          </span>
        </p>
      )}
    </section>
  );
}
