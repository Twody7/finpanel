import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { Button } from "@/shared/ui/Button";
import { nextUtcMidnight } from "./entryForm";
import { useUndoSaved } from "./holdingParts";
import { clockTime } from "./units";

/**
 * A save dated after the server's (UTC) day, said in the dialog rather than in a toast (UX
 * review §2.5): the page won't show it until the UTC day turns, and a toast gone after five
 * seconds would leave the old units on screen and invite a second entry. Undo, then Done.
 */
export function UpcomingPanel({
  message,
  entryIds,
  onClose,
}: {
  message: string;
  /** Every entry the save wrote: Undo takes them all back. */
  entryIds: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const first = useRef<HTMLParagraphElement>(null);
  const undo = useUndoSaved();
  const [undoing, setUndoing] = useState(false);
  // The next UTC midnight in local time: when the entry shows.
  const [time] = useState(() => clockTime(nextUtcMidnight(new Date()), locale));
  useEffect(() => first.current?.focus(), []);

  async function undoIt() {
    setUndoing(true);
    // A failure is said in an error toast; the panel stays for another try.
    if (await undo.run(entryIds)) onClose();
    else setUndoing(false);
  }

  return (
    <>
      <div role="status" className="flex flex-col gap-2 text-sm">
        <p ref={first} tabIndex={-1} className="font-medium text-text">
          {message}
        </p>
        <p className="text-text-muted">
          {t("investments.saved.upcoming", { time })}
        </p>
      </div>
      <div className="flex justify-between gap-2">
        <Button
          variant="secondary"
          onClick={() => void undoIt()}
          loading={undoing}
        >
          {t("common.undo")}
        </Button>
        <Button onClick={onClose} disabled={undoing}>
          {t("investments.saved.done")}
        </Button>
      </div>
    </>
  );
}
