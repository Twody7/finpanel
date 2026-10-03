import { useEffect, useId, useRef, type ReactNode } from "react";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
};

/** A modal sheet pinned to the bottom of a phone screen. `showModal` gives focus trapping and Esc. */
export function BottomSheet({ open, onClose, title, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="fixed inset-x-0 bottom-0 m-0 mt-auto max-h-[85vh] w-full max-w-none rounded-t-xl open:flex open:flex-col bg-surface p-0 text-text backdrop:bg-black/40"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <h2 id={titleId} className="truncate text-base font-semibold">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}
