import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { IconButton } from "./IconButton";
import { useBackdropDismiss } from "./backdropDismiss";
import { useModalSlot } from "./modalLayer";

type Props = {
  open: boolean;
  onClose: () => void;
  /**
   * Opt-in: what the close button and the backdrop do, where Cancel and Escape call
   * `onClose`. For an editor handed over from a row's view on a phone (`MobileList`):
   * Cancel and Escape go back to the view, × closes everything. Only for a dialog mounted
   * while open: one kept mounted and closed by `open` turning false would get `onDismiss`
   * and then `onClose` (from the `<dialog>`'s close event).
   */
  onDismiss?: () => void;
  title: string;
  children: ReactNode;
  /** Opt-in: focus this element on open instead of the browser default (the close button). */
  initialFocus?: RefObject<HTMLElement>;
  /**
   * "auto" sizes to the content (up to 40rem); "md" is always 40rem, for content that opens
   * and closes (details, a log) and must not make the dialog change width; "image" is up to
   * 72rem wide, for an enlarged screenshot. An "md" dialog is also held at the top of the
   * window rather than centred: as a form grows (an error, a summary, a list of results) it
   * grows downward, and nothing moves under the pointer. "lg" is the same at 64rem, for a
   * review that needs a table's width (the broker import), with a narrower padding on a phone
   * (`DialogActions inset="lg"` matches it).
   */
  size?: "auto" | "md" | "lg" | "image";
  /** Opt-in: while something is being saved, the close button is disabled and Escape and the backdrop do nothing. */
  closeDisabled?: boolean;
  /**
   * False: a press and release on the backdrop does nothing, while Escape and the close
   * button still close. For a step a stray click must not throw away, such as waiting for an
   * approval in another tab.
   */
  dismissOnBackdrop?: boolean;
  /**
   * True: Escape doesn't close the dialog by itself; it calls `onClose`, like the close
   * button, so the caller can ask first ("Leave the import?") and close by `open` or by
   * unmounting.
   */
  guardClose?: boolean;
  /** The heading, focusable (tabIndex -1), for a caller that moves focus to it as its
   *  content changes (a dialog of several screens). */
  titleRef?: RefObject<HTMLHeadingElement>;
  /** Shown in the header just before the close button, which keeps the outer corner (a
   *  view's pencil). */
  headerActions?: ReactNode;
  /**
   * Set (not null): shown in this dialog's body in place of `children`, hosting the `<Dialog>`
   * it renders (a row's editor opened from its view, `RowViewDialog`). That one opens no
   * second `<dialog>`: its content shows in this one's body; its title, `initialFocus`,
   * `titleRef` and `closeDisabled` stand in for this one's; and Escape calls its `onClose`
   * (back to `children`) instead of this one's. This one's close button and backdrop still
   * call this one's `onClose` (close everything). The hosted one's `size`, `onDismiss`,
   * `dismissOnBackdrop`, `guardClose` and `headerActions` are ignored: this one's apply. A
   * `<Dialog>` nested inside the hosted one (a confirmation), or among `children`, is an
   * ordinary dialog.
   */
  hosted?: ReactNode;
};

/** What a hosted `<Dialog>` hands to its host. */
type Guest = {
  title: string;
  closeDisabled: boolean;
  titleRef?: RefObject<HTMLHeadingElement>;
  /** Back to the host's own content: the hosted dialog's `onClose`. */
  back: () => void;
};

type HostApi = {
  set: (guest: Guest | null) => void;
  /** The host's close button: focus lands there when the hosted dialog names no
   *  `initialFocus`, as `showModal()` would put it. */
  closeButton: RefObject<HTMLButtonElement>;
};

const HostContext = createContext<HostApi | null>(null);

// Written out whole: Tailwind only generates classes it finds as literal text.
const SIZES: Record<NonNullable<Props["size"]>, string> = {
  auto: "max-h-[85vh] max-w-[min(40rem,92vw)]",
  md: "max-h-[85vh] max-w-[min(40rem,92vw)] mb-auto mt-[8vh] w-[min(40rem,92vw)]",
  lg: "max-h-[88vh] max-w-[min(64rem,96vw)] mb-auto mt-[6vh] w-[min(64rem,96vw)]",
  image: "max-h-[85vh] w-[min(72rem,96vw)] max-w-[min(72rem,96vw)]",
};

export function Dialog(props: Props) {
  const host = useContext(HostContext);
  if (host) return props.open ? <HostedDialog {...props} host={host} /> : null;
  return <ModalDialog {...props} />;
}

/**
 * A `<Dialog>` inside a host's `hosted`: it hands its title, `titleRef` and `closeDisabled`
 * to the host, takes Escape as its `onClose`, focuses its `initialFocus`, and renders its
 * content. Its `size`, `onDismiss`, `dismissOnBackdrop`, `guardClose` and `headerActions`
 * are ignored.
 */
function HostedDialog({
  title,
  children,
  initialFocus,
  closeDisabled = false,
  titleRef,
  onClose,
  host,
}: Omit<Props, "host" | "hosted"> & { host: HostApi }) {
  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });
  useLayoutEffect(() => {
    host.set({
      title,
      closeDisabled,
      titleRef,
      back: () => latestClose.current(),
    });
  }, [host, title, closeDisabled, titleRef]);
  useLayoutEffect(() => () => host.set(null), [host]);
  // Shown in a dialog already open: focus moves as `showModal()` would have moved it.
  useLayoutEffect(() => {
    (initialFocus?.current ?? host.closeButton.current)?.focus();
    // initialFocus is read only at the moment of showing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Its own dialogs (a confirmation) are ordinary ones again.
  return <HostContext.Provider value={null}>{children}</HostContext.Provider>;
}

function ModalDialog({
  open,
  onClose,
  onDismiss,
  title: ownTitle,
  children,
  initialFocus,
  size = "auto",
  closeDisabled: ownCloseDisabled = false,
  dismissOnBackdrop = true,
  guardClose: ownGuardClose = false,
  titleRef: ownTitleRef,
  headerActions,
  hosted,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const hosting = hosted != null;
  const [guest, setGuest] = useState<Guest | null>(null);
  const [hostApi] = useState<HostApi>(() => ({
    set: setGuest,
    closeButton: closeRef,
  }));
  const title = guest?.title ?? ownTitle;
  const titleRef = guest ? guest.titleRef : ownTitleRef;
  const closeDisabled = ownCloseDisabled || !!guest?.closeDisabled;
  // While a dialog is hosted, Escape steps back to `children` rather than closing.
  const guardClose = ownGuardClose || !!guest;
  const escape = () => (guest ? guest.back() : onClose());

  // A layout effect, so the dialog is open before the toasts move into it (below).
  useLayoutEffect(() => {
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
  // While open, this dialog's slot is where the toasts render (`modalLayer`): outside it the
  // page is inert, and a toast's Undo could be neither clicked nor focused.
  const { slot, release: releaseSlot } = useModalSlot(open);

  // The dialog element is the target of a press on its backdrop, but also of one on its own
  // scrollbar or border, and of the click that ends a drag from inside to outside (selecting
  // a field's text right to left often ends past the edge). Only a press and release outside
  // its box close it.
  const backdrop = useBackdropDismiss(
    () => {
      if (!closeDisabled && dismissOnBackdrop) (onDismiss ?? onClose)();
    },
    { outsideBox: true },
  );

  return (
    <dialog
      ref={ref}
      onClose={(e) => {
        const own = e.target === e.currentTarget;
        // A host leaves a nested dialog's close (React passes it up) to that dialog.
        if (hosting && !own) return;
        // The browser closed it on its own while the caller still holds it open: a repeated
        // Escape can make `cancel` uncancelable (Chrome's close-watcher rule), so a guarded
        // or saving dialog would vanish while mounted. It comes back; a guarded one still
        // tells the caller, which may ask first.
        if (own && open && (guardClose || closeDisabled)) {
          if (!ref.current?.open) ref.current?.showModal();
          if (!closeDisabled) escape();
          return;
        }
        // React passes a nested dialog's close up to this one too: only our own frees the slot.
        if (own) releaseSlot();
        onClose();
      }}
      onCancel={(e) => {
        if (hosting && e.target !== e.currentTarget) return;
        if (closeDisabled || guardClose) e.preventDefault();
        if (!closeDisabled) escape();
      }}
      {...backdrop}
      // Named by its own heading, and bounded so a long run history cannot outgrow a phone.
      aria-labelledby={titleId}
      className={`${SIZES[size]} overflow-y-auto rounded-xl border border-border bg-surface p-0 text-text shadow-lg backdrop:bg-brand-navy/50 open:animate-dialog-in`}
    >
      <div
        className={`flex min-w-[min(20rem,88vw)] flex-col gap-5 ${size === "lg" ? "p-4 sm:p-6" : "p-6"}`}
      >
        <div className="flex items-start justify-between gap-4">
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className="min-w-0 break-words pt-1.5 text-lg font-semibold"
          >
            {title}
          </h2>
          <div className="-mr-2 flex shrink-0 items-center gap-1">
            {headerActions}
            <IconButton
              ref={closeRef}
              label={t("common.close")}
              onClick={onDismiss ?? onClose}
              disabled={closeDisabled}
              size="sm"
              icon={<X aria-hidden="true" className="h-4 w-4" />}
            />
          </div>
        </div>
        {hosting ? (
          <HostContext.Provider value={hostApi}>{hosted}</HostContext.Provider>
        ) : (
          children
        )}
      </div>
      {/* Holds the toasts and the floating bubbles (LayerPortal) while this is the
          innermost open dialog. */}
      <div ref={slot} />
    </dialog>
  );
}
