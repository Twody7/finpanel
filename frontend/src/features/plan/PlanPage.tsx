import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  CalendarCheck,
  CheckCircle2,
  CircleDashed,
  Calculator,
  Hourglass,
  ListChecks,
  Lock,
  type LucideIcon,
} from "lucide-react";
import type { TFunction } from "i18next";
import { AppLink } from "@/app/AppLink";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useLocale } from "@/features/household/useLocale";
import { MonthSwitcher } from "@/features/expenses/MonthSwitcher";
import { addMonths, currentMonth, monthName } from "@/features/expenses/month";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge, type BadgeTone } from "@/shared/ui/Badge";
import { Button, buttonClass } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, CardRow } from "@/shared/ui/Card";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/Skeleton";
import { usePlan, type Plan } from "./api";
import { AvailableCard } from "./AvailableCard";
import { ChecklistCard } from "./ChecklistCard";
import { CloseCard } from "./CloseCard";
import { closeFrom, isConfirmed } from "./planState";
import { SplitCard } from "./SplitCard";
import "./tour";
import { WaitingCard } from "./WaitingCard";
import type { PlanSearch } from "./search";

type Shown = {
  tone: BadgeTone;
  Icon: LucideIcon;
  label: string;
  sentence: string;
};

/** The badge and next-step sentence for a month (UX spec §2). */
function describe(
  plan: Plan,
  month: string,
  locale: string,
  t: TFunction,
): Shown {
  const past = month < currentMonth();
  const name = monthName(month, locale);
  const notClosed = t("plan.next.notClosed", { month: name });
  // Live, on a confirmed plan too: an income can land after Confirm.
  const toArrive = plan.incomes.filter((i) => !i.arrived).length;
  if (plan.status === "closed") {
    const date = plan.close.closed_at
      ? new Intl.DateTimeFormat(locale, {
          day: "numeric",
          month: "short",
          year: "numeric",
        }).format(new Date(plan.close.closed_at))
      : "";
    return {
      tone: "neutral",
      Icon: Lock,
      label: t("plan.status.closed"),
      sentence: t("plan.next.closed", { date }),
    };
  }
  if (plan.status === "waiting" || plan.status === "ready") {
    if (past) {
      return {
        tone: "neutral",
        Icon: CircleDashed,
        label: t("plan.status.notPlanned"),
        sentence: notClosed,
      };
    }
    if (plan.status === "waiting") {
      return {
        tone: "neutral",
        Icon: Hourglass,
        label: t("plan.status.waiting"),
        sentence: t("plan.next.waiting", {
          arrived: plan.incomes.filter((i) => i.arrived).length,
          total: plan.incomes.length,
        }),
      };
    }
    return {
      tone: "info",
      Icon: Calculator,
      label: t("plan.status.ready"),
      sentence:
        toArrive > 0
          ? t("plan.next.readyEstimated", { count: toArrive })
          : t("plan.next.ready"),
    };
  }
  if (plan.status === "planned") {
    const progress = {
      done: plan.transfers.filter((x) => x.state !== "todo").length,
      total: plan.transfers.length,
    };
    return {
      tone: "info",
      Icon: ListChecks,
      label: t("plan.status.planned"),
      sentence: past
        ? notClosed
        : toArrive > 0
          ? t("plan.next.plannedIncome", { ...progress, count: toArrive })
          : t("plan.next.planned", progress),
    };
  }
  return {
    tone: "success",
    Icon: CheckCircle2,
    label: t("plan.status.done"),
    sentence: past
      ? notClosed
      : t("plan.next.done", {
          month: name,
          date: closeFrom(month, locale),
        }),
  };
}

function PlanSkeleton() {
  return (
    <Delayed>
      <div aria-busy="true">
        <CardRow cols="3:2">
          <div className={`${CARD} ${CARD_PADDING} flex h-full flex-col gap-4`}>
            <Skeleton className="h-5 w-40" />
            <div className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-3">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="col-span-3 grid grid-cols-subgrid">
                  <span />
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-4 w-20" />
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-3 border-t border-border pt-4">
              {Array.from({ length: 3 }, (_, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between gap-3"
                >
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-10 w-32" />
                </div>
              ))}
            </div>
          </div>
          <div className={`${CARD} ${CARD_PADDING} flex h-full flex-col gap-4`}>
            <Skeleton className="h-5 w-40" />
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-4 w-full" />
            ))}
            <div className="mt-auto flex justify-end">
              <Skeleton className="h-10 w-36" />
            </div>
          </div>
        </CardRow>
      </div>
    </Delayed>
  );
}

/**
 * The plan's cards (UX feedback spec §5). A full-width card first when there is one (Waiting
 * while waiting, Close or "at closing" on a past month), then one 3:2 row: Available on the
 * left, and on the right Split, Split above the checklist once confirmed, or only the
 * Transfers once the month is closed. Cards in the row stretch to the
 * same height; in the right-hand stack the last card takes the slack. DOM order is the phone
 * order.
 */
function PlanCards({
  plan,
  month,
  locale,
}: {
  plan: Plan;
  month: string;
  locale: string;
}) {
  const confirmed = isConfirmed(plan);
  const past = month < currentMonth();
  const closed = plan.status === "closed";
  const planning =
    plan.plannable && (plan.status === "waiting" || plan.status === "ready");
  const above = past ? (
    <CloseCard
      plan={plan}
      month={month}
      locale={locale}
      confirmed={confirmed}
    />
  ) : planning && plan.status === "waiting" ? (
    <WaitingCard plan={plan} month={month} />
  ) : null;
  // A past month that was never confirmed has no plan to show, only its Close card.
  if (!confirmed && !planning) return above;
  return (
    <>
      {above}
      <CardRow cols="3:2">
        <AvailableCard plan={plan} month={month} className="h-full" />
        {closed ? (
          // Split would repeat the transfers with nothing left to do: only their outcome.
          <ChecklistCard
            plan={plan}
            month={month}
            locale={locale}
            upcoming={false}
            className="h-full"
          />
        ) : (
          // Always a stack, even with Split alone in it: Confirm and Reopen then keep the
          // same Split card mounted, and with it the focus they move.
          <div className="flex min-w-0 flex-col gap-6">
            <SplitCard
              plan={plan}
              month={month}
              locale={locale}
              className={confirmed ? "" : "flex-1"}
            />
            {confirmed && (
              <ChecklistCard
                plan={plan}
                month={month}
                locale={locale}
                upcoming={!past}
                className="flex-1"
              />
            )}
          </div>
        )}
      </CardRow>
    </>
  );
}

export function PlanPage() {
  const { t, i18n } = useTranslation();
  const household = useLocale();
  const locale = displayLocale(i18n.language, household);
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as PlanSearch;
  const month = search.month ?? currentMonth();
  const plan = usePlan(month);
  useDocumentTitle(t("plan.title"));

  const data = plan.data;
  const shown =
    data && data.configured ? describe(data, month, locale, t) : null;

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className={PAGE}>
      <PageHeader
        title={t("plan.title")}
        description={
          shown ? (
            <div
              role="status"
              aria-label={t("plan.statusLabel")}
              className="flex flex-wrap items-center gap-2"
            >
              <Badge
                tone={shown.tone}
                icon={<shown.Icon aria-hidden="true" className="h-3.5 w-3.5" />}
              >
                {shown.label}
              </Badge>
              <span className="text-sm text-text-muted">{shown.sentence}</span>
            </div>
          ) : plan.isPending ? (
            <Delayed>
              <Skeleton className="h-6 w-48" />
            </Delayed>
          ) : undefined
        }
        actions={
          <>
            <MonthSwitcher
              month={month}
              max={addMonths(currentMonth(), 1)}
              tour="plan.month"
              onChange={(next) =>
                void navigate({
                  to: ".",
                  search: (prev: PlanSearch) => ({ ...prev, month: next }),
                })
              }
            />
            <ShowMeAround />
          </>
        }
      />
      {plan.isPending ? (
        <PlanSkeleton />
      ) : plan.isError ? (
        <Alert
          tone="danger"
          role="alert"
          title={t("plan.loadError")}
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void plan.refetch()}
            >
              {t("plan.retry")}
            </Button>
          }
        >
          {errorMessage(plan.error, t)}
        </Alert>
      ) : !plan.data.configured ? (
        <EmptyState
          icon={<CalendarCheck />}
          title={t("plan.empty.title")}
          body={t("plan.empty.body")}
          action={
            <AppLink
              to="/admin/accounts"
              data-tour="plan.roles"
              className={buttonClass("primary")}
            >
              {t("plan.empty.action")}
            </AppLink>
          }
        />
      ) : (
        <PlanCards plan={plan.data} month={month} locale={locale} />
      )}
    </section>
  );
}
