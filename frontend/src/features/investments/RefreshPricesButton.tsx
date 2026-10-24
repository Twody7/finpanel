import { useId } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { IconButton } from "@/shared/ui/IconButton";
import { useRefreshPrices } from "./useRefreshPrices";

/**
 * The ↻ after "Updated at" (Ruling 52): asks for the household's prices now. It spins until
 * the refresh has finished and the figures are read again, and waits, dimmed, for five minutes
 * after a refresh, saying until when. `aria-disabled` rather than `disabled`, so the tooltip
 * and the reason still reach a pointer and the keyboard.
 */
export function RefreshPricesButton({
  nextAllowedAt,
}: {
  nextAllowedAt: string | null;
}) {
  const { t } = useTranslation();
  const reasonId = useId();
  const { refresh, busy, waitingUntil } = useRefreshPrices(nextAllowedAt);
  const reason =
    !busy && waitingUntil
      ? t("investments.refresh.waiting", { time: waitingUntil })
      : null;
  return (
    <>
      <IconButton
        size="sm"
        // The line keeps its text height: the 32px target overlaps the gap around it.
        className={`-my-1.5 ${reason ? "cursor-not-allowed opacity-55" : ""}`}
        label={t("investments.refresh.label")}
        title={
          busy
            ? t("investments.refresh.busy")
            : (reason ?? t("investments.refresh.label"))
        }
        aria-disabled={busy || waitingUntil !== null || undefined}
        aria-busy={busy || undefined}
        aria-describedby={reason ? reasonId : undefined}
        icon={
          <RefreshCw
            aria-hidden="true"
            className={`h-4 w-4 ${busy ? "motion-safe:animate-spin" : ""}`}
          />
        }
        onClick={refresh}
      />
      {reason && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
      <span role="status" className="sr-only">
        {busy ? t("investments.refresh.busy") : ""}
      </span>
    </>
  );
}
