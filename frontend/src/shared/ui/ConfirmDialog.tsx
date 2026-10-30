import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "./Alert";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

type Props = {
  open: boolean;
  title: string;
  /** One line saying what is lost, in the user's terms. */
  body: string;
  confirmLabel: string;
  /** The safe choice's words, when "Cancel" would read as cancelling the action asked about
   *  ("Stay" against "Leave"). */
  cancelLabel?: string;
  loading?: boolean;
  /** Why the last attempt failed, shown inside the dialog so it isn't hidden behind it. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * The confirm step in front of an action that cannot be undone, modelled on the certificate
 * regeneration dialog: Cancel first, a danger-styled confirm last.
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  loading,
  error,
  onConfirm,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  // Focus starts on the safe choice: Enter on a freshly opened confirm must not destroy.
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      initialFocus={cancelRef}
    >
      <p className="max-w-prose text-sm text-text">{body}</p>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button
          ref={cancelRef}
          type="button"
          variant="secondary"
          onClick={onCancel}
        >
          {cancelLabel ?? t("common.cancel")}
        </Button>
        <Button
          type="button"
          variant="danger"
          loading={loading}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
