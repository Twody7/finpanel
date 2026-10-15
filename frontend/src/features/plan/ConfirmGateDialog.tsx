import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";

/**
 * "September isn't closed yet": asked before planning the new month. Back and cancel on the
 * left, the primary on the right (UX spec §5). Mount it while open.
 */
export function ConfirmGateDialog({
  previousName,
  currentName,
  busy,
  error,
  onCloseFirst,
  onPlanAnyway,
  onCancel,
}: {
  /** The month still open, as a name ("September"). */
  previousName: string;
  /** The month being planned, as a name ("October"). */
  currentName: string;
  busy: boolean;
  error: string | null;
  onCloseFirst: () => void;
  onPlanAnyway: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const planAnyway = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      onClose={onCancel}
      closeDisabled={busy}
      initialFocus={planAnyway}
      title={t("plan.gate.title", { month: previousName })}
    >
      <p className="text-sm text-text">
        {t("plan.gate.body", { month: previousName, current: currentName })}
      </p>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onCloseFirst} disabled={busy}>
            {t("plan.gate.close", { month: previousName })}
          </Button>
          <Button ref={planAnyway} loading={busy} onClick={onPlanAnyway}>
            {t("plan.gate.planAnyway")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
