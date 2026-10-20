import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArchiveRestore } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { RestoreDialog } from "./restore/RestoreDialog";

// As the tab's other cards: it sizes its insides by its own width.
const SECTION = `${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`;

/**
 * Admin → Backups: the way into restoring a backup over this finpanel's data. A rare, heavy
 * action on a tab visited for status, so its button is secondary: opening the dialog
 * destroys nothing.
 */
export function RestoreCard() {
  const { t } = useTranslation();
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  // A removed <dialog> doesn't give focus back: the card does, once it is gone.
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [open]);

  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <SectionHeader
        titleId={headingId}
        title={t("backup.restore.card.title")}
        description={t("backup.restore.card.description")}
      />
      <p className="max-w-prose text-sm text-text-muted">
        {t("backup.restore.card.needs")}
      </p>
      <div className="mt-auto flex justify-end">
        <Button
          ref={opener}
          variant="secondary"
          icon={<ArchiveRestore aria-hidden="true" className="h-4 w-4" />}
          onClick={() => setOpen(true)}
        >
          {t("backup.restore.card.open")}
        </Button>
      </div>
      {/* Mounted only while open, so a closed dialog keeps no files or key in memory. */}
      {open && (
        <RestoreDialog
          open
          onClose={() => {
            refocus.current = true;
            setOpen(false);
          }}
        />
      )}
    </section>
  );
}
