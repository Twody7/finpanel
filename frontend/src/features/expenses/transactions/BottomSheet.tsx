import {
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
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
  /** Just before Close, which keeps the outer corner: the entry's pencil. */
  actions?: ReactNode;
  /** Focused on opening instead of Close (the pencil, back from its editor). */
  initialFocus?: RefObject<HTMLElement>;
  children: ReactNode;
};

/** A modal sheet pinned to the bottom of a phone screen. `showModal` gives focus trapping and Esc. */
export function BottomSheet({
  open,
  onClose,
  title,
  leading,
  actions,
  initialFocus,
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
      (initialFocus?.current ?? closeRef.current)?.focus();
    }
    if (!open && el.open) el.close();
    // initialFocus is read only at the moment of opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        const own = e.target === e.currentTarget;
        if (own) release();
        // Closed by its caller (`open` turned false, e.g. handing over to an editor): there
        // is nothing to tell it.
        if (own && !open) return;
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
        {/* The sheet is the entry's view: its title wraps, never truncated. Its first line
            sits level with the 44px buttons beside it. */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            {leading}
            <h2
              id={titleId}
              className="min-w-0 break-words py-2.5 text-base font-semibold"
            >
              {title}
            </h2>
          </div>
          <div className="-mr-2 flex shrink-0 items-center gap-1">
            {actions}
            <IconButton
              ref={closeRef}
              label={t("common.close")}
              onClick={onClose}
              className="h-11 w-11"
              icon={<X aria-hidden="true" className="h-5 w-5" />}
            />
          </div>
        </div>
        {children}
      </div>
      {/* Holds the toasts and the floating bubbles (LayerPortal) while this is the innermost open modal. */}
      <div ref={slot} />
    </dialog>
  );
}
