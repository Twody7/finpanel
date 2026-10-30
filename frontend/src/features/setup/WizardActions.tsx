import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/shared/ui/Button";

type Props = {
  /** Absent on the first editable step: the account before it cannot be redone. */
  onBack?: () => void;
  onSkip?: () => void;
  /** Skips every remaining step and jumps to Review. */
  onFinishLater?: () => void;
  /** The step's forward action, rendered rightmost. */
  primary: ReactNode;
  /** A save is running: the other exits wait for it. */
  busy?: boolean;
};

/**
 * The action row shared by every wizard step, set off from the step's content by a rule.
 * Wizard convention: Back sits on the far left, the forward actions on the right with the
 * primary rightmost; the "skip everything" exit is demoted to a quiet line underneath so it
 * does not compete with the primary. When a phone is too narrow for one row, the forward
 * group wraps below Back as a unit, so reading order still matches the DOM order.
 */
export function WizardActions({
  onBack,
  onSkip,
  onFinishLater,
  primary,
  busy,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="mt-2 flex flex-col gap-3 border-t border-border pt-5">
      <div className="flex flex-wrap items-center gap-2">
        {onBack && (
          <Button
            type="button"
            variant="secondary"
            onClick={onBack}
            // The arrow is decoration, and it has to flip in a right-to-left language.
            icon={
              <ArrowLeft
                aria-hidden="true"
                className="h-4 w-4 rtl:rotate-180"
              />
            }
          >
            {t("common.back")}
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {onSkip && (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={onSkip}
            >
              {t("common.skipStep")}
            </Button>
          )}
          {primary}
        </div>
      </div>
      {onFinishLater && (
        <div className="flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={onFinishLater}
          >
            {t("common.skipRest")}
          </Button>
        </div>
      )}
    </div>
  );
}
