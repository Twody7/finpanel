import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsMutating } from "@tanstack/react-query";
import { AppLink } from "@/app/AppLink";
import { useNavigateFn } from "@/app/navigate";
import { addMonths, monthName } from "@/features/expenses/month";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { compare, sign } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { planKeys, useConfirmPlan, useReopenPlan, type Plan } from "./api";
import { ConfirmGateDialog } from "./ConfirmGateDialog";
import { CHECKLIST_TITLE_ID, focusHeading } from "./ids";
import { useMoney, withAmount } from "./money";
import { hasDestinations, isConfirmed, trimShare } from "./planState";

const LINK = "font-medium text-primary underline underline-offset-2";

/** Card 3: what each account gets, and Confirm plan with the previous-month gate (UX spec §5). */
export function SplitCard({
  plan,
  month,
  locale,
  className = "",
}: {
  plan: Plan;
  month: string;
  locale: string;
  /** How the card sits in its row (h-full alone in a cell). */
  className?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const { money, whole } = useMoney(plan.currency);
  const titleId = useId();
  const reasonId = useId();
  const confirm = useConfirmPlan(month);
  const reopen = useReopenPlan(month);
  const editing = useIsMutating({ mutationKey: planKeys.editing(month) }) > 0;
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  const [gate, setGate] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!refocus || !confirmRef.current) return;
    confirmRef.current.focus();
    setRefocus(false);
  }, [refocus, plan.status]);

  const confirmed = isConfirmed(plan);
  const destinations = hasDestinations(plan);
  const sharesOk = compare(plan.shares_total, "100") === 0;
  const waiting = plan.status === "waiting";

  // The first reason that applies is the one shown; Confirm stays disabled while any does.
  const reason = confirmed
    ? null
    : !destinations
      ? ("noDestinations" as const)
      : !sharesOk
        ? ("shares" as const)
        : waiting
          ? ("waiting" as const)
          : editing
            ? ("saving" as const)
            : null;

  const openGate = () => {
    setGateError(null);
    setGate(plan.previous_open ?? addMonths(month, -1));
  };

  const done = () => focusHeading(CHECKLIST_TITLE_ID, true);

  const onConfirm = async () => {
    setError(null);
    if (plan.previous_open) {
      openGate();
      return;
    }
    try {
      await confirm.mutateAsync(false);
      done();
    } catch (e) {
      if (isApiError(e) && e.type === "previous-month-open") openGate();
      else setError(errorMessage(e, t));
    }
  };

  const planAnyway = async () => {
    setGateError(null);
    try {
      await confirm.mutateAsync(true);
      setGate(null);
      done();
    } catch (e) {
      setGateError(errorMessage(e, t));
    }
  };

  const onReopen = async () => {
    setError(null);
    try {
      await reopen.mutateAsync();
      setRefocus(true);
    } catch (e) {
      setError(errorMessage(e, t));
    }
  };

  const reasonText =
    reason === "shares"
      ? t("plan.split.reason.shares", { total: trimShare(plan.shares_total) })
      : reason
        ? t(`plan.split.reason.${reason}`)
        : null;

  const rounded =
    plan.rounding_step !== "none" && sign(plan.breakdown.remainder) > 0;

  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 ${className}`}
    >
      <SectionHeader
        titleId={titleId}
        title={t("plan.split.title")}
        description={t(
          confirmed
            ? "plan.split.descriptionPlanned"
            : "plan.split.descriptionPreview",
        )}
        actions={
          !plan.plannable ? undefined : (
            <AppLink to="/admin/plan" className="link text-sm">
              {t("plan.split.changeShares")}
            </AppLink>
          )
        }
      />
      {plan.transfers.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border">
          {plan.transfers.map((x) => (
            <li
              key={x.account_id}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-6 py-2.5"
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-text">
                  {x.display_name}
                </span>
                <span className="text-xs text-text-muted">
                  {t(`plan.split.role.${x.role ?? "none"}`)}
                </span>
              </span>
              <span className="text-sm tabular-nums text-text-muted">
                {trimShare(x.share)}%
              </span>
              <span className="text-sm font-semibold tabular-nums text-text">
                {money(x.amount)}
              </span>
            </li>
          ))}
        </ul>
      ) : !confirmed && !destinations ? (
        <p className="text-sm text-text-muted">
          {t("plan.split.noDestinations")}{" "}
          <AppLink to="/admin/accounts" className={LINK}>
            {t("plan.split.setUp")}
          </AppLink>
        </p>
      ) : (
        <p className="text-sm text-text-muted">{t("plan.split.nothing")}</p>
      )}
      {rounded && plan.transfers.length > 0 && (
        <p className="text-xs text-text-muted">
          {withAmount(
            t,
            "plan.split.rounding",
            money(plan.breakdown.remainder),
            {
              step: whole(plan.rounding_step),
            },
          )}
        </p>
      )}
      {plan.status === "ready" && sign(plan.breakdown.incomes_expected) > 0 && (
        // Started anyway: the sum counts money that isn't in the account yet.
        <Alert tone="info">
          {withAmount(
            t,
            "plan.split.estimateNote",
            money(plan.breakdown.incomes_expected),
          )}
        </Alert>
      )}
      <div className="mt-auto flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-end gap-3">
          {reasonText ? (
            <span id={reasonId} className="mr-auto text-sm text-text-muted">
              {reasonText}
              {reason === "shares" && (
                <>
                  {" "}
                  <AppLink to="/admin/plan" className={LINK}>
                    {t("plan.split.changeShares")}
                  </AppLink>
                </>
              )}
            </span>
          ) : confirmed ? (
            <span className="mr-auto text-sm text-text-muted">
              {plan.confirmed_at
                ? t("plan.split.confirmedOn", {
                    date: new Intl.DateTimeFormat(locale, {
                      day: "numeric",
                      month: "short",
                    }).format(new Date(plan.confirmed_at)),
                  })
                : t("plan.split.confirmed")}
              {plan.plannable && (
                <>
                  {" · "}
                  {t("plan.split.sharesNextPlan")}
                </>
              )}
              {plan.status === "planned" && !plan.can_reopen && (
                <>
                  {" · "}
                  {t("plan.split.cantReopen")}
                </>
              )}
            </span>
          ) : null}
          {!confirmed ? (
            <Button
              ref={confirmRef}
              loading={confirm.isPending && !gate}
              disabled={reason !== null}
              aria-describedby={reasonText ? reasonId : undefined}
              onClick={() => void onConfirm()}
            >
              {t("plan.split.confirm")}
            </Button>
          ) : plan.status === "planned" && plan.can_reopen && plan.plannable ? (
            <Button
              variant="secondary"
              loading={reopen.isPending}
              onClick={() => void onReopen()}
            >
              {t("plan.split.reopen")}
            </Button>
          ) : null}
        </div>
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
      </div>
      {gate && (
        <ConfirmGateDialog
          previousName={monthName(gate, locale)}
          currentName={monthName(month, locale)}
          busy={confirm.isPending}
          error={gateError}
          onCancel={() => setGate(null)}
          onCloseFirst={() => {
            setGate(null);
            navigate({ to: "/plan", search: () => ({ month: gate }) });
          }}
          onPlanAnyway={() => void planAnyway()}
        />
      )}
    </section>
  );
}
