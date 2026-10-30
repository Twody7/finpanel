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
import { useChildren } from "@/features/children/api";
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
  const children = useChildren({ enabled: outcome.household === "done" });
  // The Household row says so when children's savings were turned on there.
  const childrenLine = !children.data?.enabled
    ? null
    : children.data.children.length
      ? t("setup.review.children", {
          names: children.data.children.map((c) => c.name).join(", "),
        })
      : t("setup.review.childrenOn");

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
                <td className="w-full max-w-0 py-2.5 pr-3 font-medium text-text">
                  {t(`setup.steps.${s}`)}
                  {s === "household" && done && childrenLine && (
                    <div
                      title={childrenLine}
                      className="truncate text-xs font-normal text-text-muted"
                    >
                      {childrenLine}
                    </div>
                  )}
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
                      {/* A phone's width has no room for the word: the pencil stays, and the
                          name says which step ("Edit" five times says nothing on its own). */}
                      <span aria-hidden="true" className="hidden sm:inline">
                        {t("setup.edit")}
                      </span>
                      <span className="sr-only">
                        {t("setup.edit")} {t(`setup.steps.${s}`)}
                      </span>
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
