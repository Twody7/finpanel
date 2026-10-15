import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { IconButton } from "./IconButton";
import { registerModalSlot } from "./modalLayer";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Opt-in: focus this element on open instead of the browser default (the close button). */
  initialFocus?: RefObject<HTMLElement>;
  /**
   * "auto" sizes to the content (up to 40rem); "md" is always 40rem, for content that opens
   * and closes (details, a log) and must not make the dialog change width.
   */
  size?: "auto" | "md";
  /** Opt-in: while something is being saved, the close button is disabled and Escape and the backdrop do nothing. */
  closeDisabled?: boolean;
};

export function Dialog({
  open,
  onClose,
  title,
  children,
  initialFocus,
  size = "auto",
  closeDisabled = false,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // While open, this dialog's slot is where the toasts render (`modalLayer`): outside it the
  // page is inert, and a toast's Undo could be neither clicked nor focused.
  const release = useRef<(() => void) | null>(null);
  const releaseSlot = () => {
    release.current?.();
    release.current = null;
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      if (slot.current) release.current = registerModalSlot(slot.current);
      initialFocus?.current?.focus();
    }
    if (!open) {
      if (el.open) el.close();
      releaseSlot();
    }
    // initialFocus is read only at the moment of opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // Unmounted while open: the toasts go back to the page.
  useEffect(() => releaseSlot, []);

  // The <dialog> box itself has no padding, so a click whose target is the dialog element
  // (rather than something inside the content wrapper) can only have landed on the backdrop.
  const onBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget && !closeDisabled) onClose();
  };

  return (
    <dialog
      ref={ref}
      onClose={(e) => {
        // React passes a nested dialog's close up to this one too: only our own frees the slot.
        if (e.target === e.currentTarget) releaseSlot();
        onClose();
      }}
      onCancel={(e) => {
        if (closeDisabled) e.preventDefault();
        else onClose();
      }}
      onClick={onBackdropClick}
      // Named by its own heading, and bounded so a long run history cannot outgrow a phone.
      aria-labelledby={titleId}
      className={`max-h-[85vh] max-w-[min(40rem,92vw)] ${size === "md" ? "w-[min(40rem,92vw)]" : ""} overflow-y-auto rounded-xl border border-border bg-surface p-0 text-text shadow-lg backdrop:bg-brand-navy/50 open:animate-dialog-in`}
    >
      <div className="flex min-w-[min(20rem,88vw)] flex-col gap-5 p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id={titleId} className="pt-1.5 text-lg font-semibold">
            {title}
          </h2>
          <IconButton
            label={t("common.close")}
            onClick={onClose}
            disabled={closeDisabled}
            size="sm"
            className="-mr-2"
            icon={<X aria-hidden="true" className="h-4 w-4" />}
          />
        </div>
        {children}
      </div>
      {/* Filled by ToastProvider while this is the innermost open dialog; React never
          renders into it. */}
      <div ref={slot} />
    </dialog>
  );
}
