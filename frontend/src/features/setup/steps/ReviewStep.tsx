import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, CircleDashed, Pencil } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { WizardActions } from "../WizardActions";
import { errorMessage } from "@/shared/api/errorMessage";
import { useCompleteSetup } from "@/features/household/useHousehold";
import { useNavigateFn } from "@/app/navigate";
import type { StepKey } from "../SetupWizard";

type Props = {
  steps: StepKey[];
  outcome: Partial<Record<StepKey, "done" | "skipped">>;
  onEdit: (step: StepKey) => void;
  /** Steps whose Edit action is hidden (already final, e.g. the created account). */
  locked?: StepKey[];
  onBack?: () => void;
};

export function ReviewStep({
  steps,
  outcome,
  onEdit,
  locked = [],
  onBack,
}: Props) {
  const { t } = useTranslation();
  const complete = useCompleteSetup();
  const navigate = useNavigateFn();
  const [error, setError] = useState<string | null>(null);

  async function finish() {
    setError(null);
    try {
      await complete.mutateAsync();
      navigate({ to: "/" });
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-lg font-semibold tracking-tight text-text">
        {t("setup.review.title")}
      </h2>
      <table className="w-full border-b border-border text-sm">
        <caption className="sr-only">{t("setup.review.caption")}</caption>
        <tbody>
          {steps.map((s) => {
            const done = outcome[s] === "done";
            return (
              <tr key={s} className="border-t border-border">
                <td className="py-2.5 pr-3 font-medium text-text">
                  {t(`setup.steps.${s}`)}
                </td>
                <td className="py-2.5 pr-3">
                  {/* The word carries the outcome; tint and icon only reinforce it. */}
                  <Badge
                    tone={done ? "success" : "neutral"}
                    icon={
                      done ? (
                        <CheckCircle2
                          aria-hidden="true"
                          className="h-3.5 w-3.5 text-success"
                        />
                      ) : (
                        <CircleDashed
                          aria-hidden="true"
                          className="h-3.5 w-3.5 text-text-muted"
                        />
                      )
                    }
                  >
                    {done ? t("setup.done") : t("setup.skipped")}
                  </Badge>
                </td>
                <td className="py-1.5 text-right">
                  {!locked.includes(s) && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={
                        <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                      }
                      onClick={() => onEdit(s)}
                    >
                      {t("setup.edit")}
                      {/* "Edit" five times over says nothing to a screen reader on its own. */}
                      <span className="sr-only"> {t(`setup.steps.${s}`)}</span>
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <WizardActions
        onBack={onBack}
        primary={
          <Button
            type="button"
            onClick={() => void finish()}
            loading={complete.isPending}
          >
            {t("setup.finish")}
          </Button>
        }
      />
    </div>
  );
}
