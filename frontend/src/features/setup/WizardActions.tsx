import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";

type Props = {
  /** Absent on the first editable step: the account before it cannot be redone. */
  onBack?: () => void;
  onSkip?: () => void;
  /** Skips every remaining step and jumps to Review. */
  onFinishLater?: () => void;
  /** The step's forward action, rendered rightmost. */
  primary: ReactNode;
};

/**
 * The action row shared by every wizard step. Wizard convention: Back sits on the far left,
 * the forward actions on the right with the primary rightmost; the "skip everything" exit is
 * demoted to a quiet line underneath so it does not compete with the primary.
 */
export function WizardActions({
  onBack,
  onSkip,
  onFinishLater,
  primary,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          {onBack && (
            <Button type="button" variant="ghost" onClick={onBack}>
              ← {t("common.back")}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onSkip && (
            <Button
              type="button"
              variant="ghost"
              className="border-transparent text-text-muted"
              onClick={onSkip}
            >
              {t("common.skipStep")}
            </Button>
          )}
          {primary}
        </div>
      </div>
      {onFinishLater && (
        <div className="text-right">
          <button
            type="button"
            onClick={onFinishLater}
            className="text-xs text-text-muted underline-offset-2 hover:underline focus-visible:underline"
          >
            {t("common.skipRest")}
          </button>
        </div>
      )}
    </div>
  );
}
