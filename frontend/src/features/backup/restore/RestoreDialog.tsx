import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigateFn } from "@/app/navigate";
import { Dialog } from "@/shared/ui/Dialog";
import { goRestarting } from "@/features/restart/search";
import { RestoreForm } from "./RestoreForm";

/**
 * Admin → Backups' restore. One width in every phase. A stray click on the backdrop never
 * throws away two chosen files and a pasted key, and while the upload or the restore runs
 * neither Escape nor the close button closes it: Stop upload is the only way out of an
 * upload, and a restore can't be stopped. Once the server answers, the restarting page takes
 * over (the dialog goes with the page).
 */
export function RestoreDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const [busy, setBusy] = useState(false);
  const chooseRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("backup.restore.dialog.title")}
      size="md"
      closeDisabled={busy}
      dismissOnBackdrop={false}
      initialFocus={chooseRef}
    >
      <RestoreForm
        mode="admin"
        chooseRef={chooseRef}
        onBusy={setBusy}
        onLeave={onClose}
        onRestored={(landing) => goRestarting(navigate, landing)}
      />
    </Dialog>
  );
}
