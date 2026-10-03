import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Opt-in: focus this element on open instead of the browser default (the close button). */
  initialFocus?: RefObject<HTMLElement>;
};

export function Dialog({
  open,
  onClose,
  title,
  children,
  initialFocus,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      initialFocus?.current?.focus();
    }
    if (!open && el.open) el.close();
    // initialFocus is read only at the moment of opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The <dialog> box itself has no padding, so a click whose target is the dialog element
  // (rather than something inside the content wrapper) can only have landed on the backdrop.
  const onBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={onClose}
      onClick={onBackdropClick}
      // Named by its own heading, and bounded so a long run history cannot outgrow a phone.
      aria-labelledby={titleId}
      className="max-h-[85vh] max-w-[min(40rem,92vw)] overflow-y-auto rounded-lg bg-surface p-0 text-text backdrop:bg-black/40"
    >
      <div className="flex min-w-[min(20rem,88vw)] flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={onClose}
            className="-mr-2 -mt-1 rounded p-1 text-text-muted hover:bg-surface-muted hover:text-text"
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
