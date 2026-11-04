import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";

/** The rule a pick must go into couldn't be read: why, and a retry (`useMergeRule`). */
export function RuleUnavailableAlert({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Alert
      tone="danger"
      role="alert"
      title={t("plan.link.ruleError")}
      action={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      }
    >
      {error
        ? `${errorMessage(error, t)} ${t("plan.link.ruleErrorHint")}`
        : t("plan.link.ruleErrorHint")}
    </Alert>
  );
}
