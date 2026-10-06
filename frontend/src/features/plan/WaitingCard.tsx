import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { useStartAnyway, type Plan } from "./api";
import { AVAILABLE_TITLE_ID, focusHeading } from "./ids";
import { byArrival, IncomeRow } from "./IncomeRow";

/**
 * Card 1, only while waiting: the incomes still to arrive, and the way out of waiting for
 * them (UX spec §3; feedback spec §3.5). Full width above the Available | Split row; from a
 * 56rem container the list takes the wide column and Start anyway sits bottom-right, above
 * Split's Confirm.
 */
export function WaitingCard({ plan, month }: { plan: Plan; month: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const start = useStartAnyway(month);
  const [error, setError] = useState<string | null>(null);
  const arrived = plan.incomes.filter((i) => i.arrived).length;

  const startAnyway = async () => {
    setError(null);
    try {
      await start.mutateAsync();
      focusHeading(AVAILABLE_TITLE_ID);
    } catch (e) {
      setError(errorMessage(e, t));
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`}
    >
      <SectionHeader
        titleId={titleId}
        title={t("plan.waiting.title")}
        description={t("plan.waiting.description")}
        actions={
          <span className="text-sm text-text-muted">
            {t("plan.waiting.progress", {
              arrived,
              total: plan.incomes.length,
            })}
          </span>
        }
      />
      <div className="grid flex-1 grid-cols-1 gap-4 [@container(min-width:56rem)]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] [@container(min-width:56rem)]:gap-8">
        <ul className="flex flex-col divide-y divide-border">
          {byArrival(plan.incomes).map((income) => (
            <IncomeRow
              key={income.rule_id}
              income={income}
              month={month}
              currency={plan.currency}
              frozen={false}
            />
          ))}
        </ul>
        <div className="flex flex-col justify-end gap-3 [@container(min-width:56rem)]:border-l [@container(min-width:56rem)]:border-border [@container(min-width:56rem)]:pl-8">
          <div className="flex flex-wrap items-center justify-end gap-3 [@container(min-width:56rem)]:flex-col [@container(min-width:56rem)]:items-end">
            <span className="text-sm text-text-muted [@container(min-width:56rem)]:text-right">
              {t("plan.waiting.startHint")}
            </span>
            <Button
              variant="secondary"
              loading={start.isPending}
              onClick={() => void startAnyway()}
            >
              {t("plan.waiting.startAnyway")}
            </Button>
          </div>
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
        </div>
      </div>
    </section>
  );
}
