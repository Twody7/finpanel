import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { IconButton } from "@/shared/ui/IconButton";
import { useModalSlot } from "@/shared/ui/modalLayer";
import { useBackdropDismiss } from "@/shared/ui/backdropDismiss";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Before the title, on its line: the entry's web search. */
  leading?: ReactNode;
  children: ReactNode;
};

/** A modal sheet pinned to the bottom of a phone screen. `showModal` gives focus trapping and Esc. */
export function BottomSheet({
  open,
  onClose,
  title,
  leading,
  children,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // A layout effect, so the sheet is open before the toasts move into its slot.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // showModal focuses the first control, which may be the web search before the title:
      // Enter straight away must not search. Close is the safe place to start.
      closeRef.current?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);
  // Outside the sheet the page is inert: the toasts render in its slot while it is open.
  const { slot, release } = useModalSlot(open);
  // A press and release on the backdrop above the sheet close it; a drag out of it does not.
  const backdrop = useBackdropDismiss(onClose, { outsideBox: true });
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={(e) => {
        if (e.target === e.currentTarget) release();
        onClose();
      }}
      {...backdrop}
      className="fixed inset-x-0 bottom-0 m-0 mt-auto max-h-[85vh] w-full max-w-none rounded-t-xl border-t border-border bg-surface p-0 text-text shadow-lg backdrop:bg-brand-navy/50 open:flex open:animate-dialog-in open:flex-col"
    >
      {/* The bottom inset keeps the last control clear of a phone's home indicator. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
        <span
          aria-hidden="true"
          className="mx-auto h-1 w-10 shrink-0 rounded-full bg-border-strong"
        />
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {leading}
            <h2 id={titleId} className="truncate text-base font-semibold">
              {title}
            </h2>
          </div>
          <IconButton
            ref={closeRef}
            label={t("common.close")}
            onClick={onClose}
            className="-mr-2 h-11 w-11"
            icon={<X aria-hidden="true" className="h-5 w-5" />}
          />
        </div>
        {children}
      </div>
      {/* Filled by ToastProvider while this is the innermost open modal. */}
      <div ref={slot} />
    </dialog>
  );
}
