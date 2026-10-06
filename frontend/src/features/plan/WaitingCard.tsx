import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Hourglass } from "lucide-react";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { useStartAnyway, type IncomeLine, type Plan } from "./api";
import { AVAILABLE_TITLE_ID, focusHeading } from "./ids";
import {
  AmountEditor,
  LineFeedback,
  LineHint,
  ResetSlot,
  useLineSave,
} from "./LineParts";
import { useMoney } from "./money";

function IncomeRow({
  income,
  month,
  currency,
}: {
  income: IncomeLine;
  month: string;
  currency: string;
}) {
  const { t } = useTranslation();
  const { money } = useMoney(currency);
  const { save, saving, error } = useLineSave(month, income.rule_id);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const amountLabel = t("plan.amountLabel", { label: income.label });

  return (
    <li className="grid min-h-12 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2">
      {income.arrived ? (
        <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-success" />
      ) : (
        <Hourglass aria-hidden="true" className="h-5 w-5 text-text-muted" />
      )}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-text">
          {income.label}
        </span>
        {income.arrived ? (
          <span className="text-xs text-text-muted">
            {t("plan.waiting.arrived")}
          </span>
        ) : (
          <LineHint line={income} currency={currency} />
        )}
      </div>
      {income.arrived && income.arrived_amount != null ? (
        <span className="text-sm font-medium tabular-nums text-text">
          {money(income.arrived_amount)}
        </span>
      ) : (
        <span className="flex items-center gap-1">
          <AmountEditor
            label={amountLabel}
            value={income.amount}
            disabled={saving}
            invalid={invalid}
            errorId={errorId}
            onInvalid={setInvalid}
            onCommit={(amount) => save({ amount, included: true })}
          />
          <ResetSlot
            saving={saving}
            overridden={income.overridden}
            label={income.label}
            onReset={() => void save({ amount: null, included: true })}
          />
        </span>
      )}
      <div className="col-span-3 flex flex-col gap-2 empty:hidden">
        <LineFeedback invalid={invalid} errorId={errorId} error={error} />
      </div>
    </li>
  );
}

/** Card 1: the incomes still to arrive, and the way out of waiting for them (UX spec §3). */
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
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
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
      <ul className="flex flex-col divide-y divide-border">
        {plan.incomes.map((income) => (
          <IncomeRow
            key={income.rule_id}
            income={income}
            month={month}
            currency={plan.currency}
          />
        ))}
      </ul>
      <div className="mt-auto flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="text-sm text-text-muted">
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
    </section>
  );
}
