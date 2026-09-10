import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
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
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.review.title")}</h2>
      <table className="w-full text-sm">
        <tbody>
          {steps.map((s) => (
            <tr key={s} className="border-t border-text-muted/10">
              <td className="py-2">{t(`setup.steps.${s}`)}</td>
              <td className="py-2">
                <Badge tone={outcome[s] === "done" ? "positive" : "neutral"}>
                  {outcome[s] === "done" ? t("setup.done") : t("setup.skipped")}
                </Badge>
              </td>
              <td className="py-2 text-right">
                {!locked.includes(s) && (
                  <Button variant="ghost" onClick={() => onEdit(s)}>
                    {t("setup.edit")}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-text-muted">
        {t("setup.review.masterKeyWarning")}
      </p>
      <p className="text-sm text-text-muted">{t("setup.review.totpNote")}</p>
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button onClick={() => void finish()} loading={complete.isPending}>
          {t("setup.goToDashboard")}
        </Button>
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            onClick={onBack}
            className="ml-auto"
          >
            ← {t("common.back")}
          </Button>
        )}
      </div>
    </div>
  );
}
