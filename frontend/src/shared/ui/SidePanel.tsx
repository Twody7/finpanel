import {
  forwardRef,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { IconButton } from "./IconButton";
import { useModalSlot } from "./modalLayer";

/** From this width the panel docks beside the page; below it, it is a full-screen sheet. */
export const SIDE_PANEL_DOCKED = "(min-width: 1024px)";
/** The docked panel's width. The toast stack reads it (as `--side-panel-w`) to stay clear. */
const DOCKED_WIDTH = "clamp(22rem, 30vw, 36rem)";

export type SidePanelHandle = {
  /** Moves focus into the panel (its close button), e.g. from a button that would reopen it. */
  focus: () => void;
};

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Under the title, e.g. which environment a guide is for. */
  subtitle?: ReactNode;
  /** Kept in view under the scrolling body: the step's Back / Next. */
  footer?: ReactNode;
  children: ReactNode;
  /** The close button's name; "Close" by default. */
  closeLabel?: string;
  /**
   * Where focus goes on close when the element that opened the panel is gone (the panel
   * outlives page changes) or was never known (opened from a link or a reload).
   */
  returnFocusTo?: () => HTMLElement | null;
  /** False when whoever closes the panel moves focus somewhere itself. */
  returnFocus?: boolean;
};

/**
 * A right-hand panel that works beside the page, such as a setup guide followed while
 * another site is open in its own window.
 *
 * From 1024px (the viewport, since this is page chrome) it is docked: an `<aside>` that the
 * caller places as the last child of a flex row next to `<main>`, so it pushes the content
 * aside and never covers it. It is not modal: the page stays usable, Esc closes it only while
 * focus is inside it, and the toasts stay on the page, shifted clear of it.
 *
 * Below 1024px there is no room beside the page, so it is a full-screen modal `<dialog>`:
 * focus is held inside, Esc closes it, and the toasts render in its slot (`modalLayer`),
 * since everything outside is inert.
 *
 * Either way, opening moves focus to the close button, and closing puts it back on the
 * element that opened the panel, or on `returnFocusTo()` when that one is gone.
 */
export const SidePanel = forwardRef<SidePanelHandle, Props>(function SidePanel(
  {
    open,
    onClose,
    title,
    subtitle,
    footer,
    children,
    closeLabel,
    returnFocusTo,
    returnFocus = true,
  },
  ref,
) {
  const { t } = useTranslation();
  const docked = useMediaQuery(SIDE_PANEL_DOCKED);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // Docked, the panel is sticky at the top of the page's flow: a plain focus() would scroll
  // the page up to it, away from the card that opened it.
  useImperativeHandle(ref, () => ({
    focus: () => closeRef.current?.focus({ preventScroll: true }),
  }));

  // The contents render once, into this element, which moves between the docked <aside> and
  // the sheet's <dialog>. Rendering them inside either would remount them when the window
  // crosses 1024px, losing what they hold (a typed link, an open list, the scroll).
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "flex min-h-0 flex-1 flex-col";
    return el;
  });
  const frame = useRef<HTMLDivElement>(null);
  // The control inside that last had the focus. Moving the element takes the focus away
  // without a blur, so it is put back after the move.
  const lastFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const onIn = (e: FocusEvent) => {
      lastFocus.current = e.target instanceof HTMLElement ? e.target : null;
    };
    const onOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if (next instanceof Node && !host.contains(next))
        lastFocus.current = null;
    };
    host.addEventListener("focusin", onIn);
    host.addEventListener("focusout", onOut);
    return () => {
      host.removeEventListener("focusin", onIn);
      host.removeEventListener("focusout", onOut);
    };
  }, [host]);
  // The scrolling body and its last scroll position: a moved element starts at the top, and
  // by the time this component's effects run the old frame (and the scroll) is already gone.
  const body = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  // Declared before the focus effects below, so the contents are in place when they run.
  useLayoutEffect(() => {
    if (!open || !frame.current) return;
    frame.current.appendChild(host);
    if (body.current && scrollTop.current)
      body.current.scrollTop = scrollTop.current;
    // Wherever focus went meanwhile (the page's body as the old frame left, or the new
    // <dialog> itself, which showModal() focuses while the frame is still empty), it goes
    // back to the control inside that had it.
    const was = lastFocus.current;
    if (was && host.contains(was) && !host.contains(document.activeElement))
      was.focus({ preventScroll: true });
  }, [open, docked, host]);

  // Read when the panel closes, not when it opened.
  const restore = useRef({ returnFocus, returnFocusTo });
  restore.current = { returnFocus, returnFocusTo };
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  // On the transition only, so StrictMode's second run and a remount that is already open
  // (the panel carried to another page) neither steal the focus back nor lose the opener.
  useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      const active = document.activeElement;
      opener.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
      closeRef.current?.focus({ preventScroll: true });
    }
    if (!open && wasOpen.current) {
      const active = document.activeElement;
      // Only focus that the panel took with it: a click elsewhere on the page stays put.
      const lost = !active || active === document.body;
      const { returnFocus: wanted, returnFocusTo: fallback } = restore.current;
      if (lost && wanted) {
        const target = opener.current?.isConnected
          ? opener.current
          : (fallback?.() ?? null);
        target?.focus();
      }
      opener.current = null;
      lastFocus.current = null;
      scrollTop.current = 0;
    }
    wasOpen.current = open;
  }, [open]);

  if (!open) return null;

  // Esc while focus is in the docked panel. As a sheet the dialog's own cancel does it.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!docked || e.key !== "Escape" || e.defaultPrevented) return;
    // A dialog opened from inside the panel (an enlarged screenshot) handles its own Esc.
    if ((e.target as Element).closest("dialog")) return;
    onClose();
  };

  const contents = (
    // Not a box of its own: the host element above carries the flex column.
    <div onKeyDown={onKeyDown} className="contents">
      <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1.5">
          <h2 id={titleId} className="text-base font-semibold text-text">
            {title}
          </h2>
          {subtitle && <p className="text-sm text-text-muted">{subtitle}</p>}
        </div>
        <IconButton
          ref={closeRef}
          label={closeLabel ?? t("common.close")}
          onClick={onClose}
          className="-mr-2"
          icon={<X aria-hidden="true" className="h-5 w-5" />}
        />
      </div>
      <div
        ref={body}
        onScroll={(e) => {
          scrollTop.current = e.currentTarget.scrollTop;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5"
      >
        {children}
      </div>
      {footer && (
        // The bottom inset keeps the buttons clear of a phone's home indicator.
        <div className="shrink-0 border-t border-border bg-surface px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5">
          {footer}
        </div>
      )}
    </div>
  );

  return (
    <>
      {docked ? (
        <Docked titleId={titleId} frame={frame} />
      ) : (
        <Sheet titleId={titleId} onClose={onClose} frame={frame} />
      )}
      {/* A sibling of the frame in React's tree, so swapping the frame keeps it mounted. */}
      {createPortal(contents, host)}
    </>
  );
});

/** Where the docked panel's contents go: a flex column filling the <aside>. */
const FRAME = "flex min-h-0 flex-1 flex-col";

function Docked({
  titleId,
  frame,
}: {
  titleId: string;
  frame: RefObject<HTMLDivElement>;
}) {
  // The toast stack sits bottom-right of the viewport; this moves it left of the panel, over
  // the page, instead of on top of the panel's footer.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--side-panel-w", DOCKED_WIDTH);
    return () => {
      root.style.removeProperty("--side-panel-w");
    };
  }, []);

  return (
    <aside
      role="complementary"
      aria-labelledby={titleId}
      // Sticky at full height beside the page: border-led, no shadow, as a docked surface.
      // The width is DOCKED_WIDTH, spelled out for Tailwind.
      className="sticky top-0 flex h-dvh w-[clamp(22rem,30vw,36rem)] shrink-0 flex-col self-start border-l border-border bg-surface text-text"
    >
      <div ref={frame} className={FRAME} />
    </aside>
  );
}

function Sheet({
  titleId,
  onClose,
  frame,
}: {
  titleId: string;
  onClose: () => void;
  frame: RefObject<HTMLDivElement>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A layout effect, so the sheet is open before the toasts move into it (below), and
  // before the panel's own effects (a parent's run after) move the contents in and focus.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);
  // Outside the sheet the page is inert: the toasts render in its slot while it is open.
  const { slot, release } = useModalSlot(true);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // React passes a nested dialog's cancel up to this one too: only our own counts.
        if (e.target !== e.currentTarget) return;
        // Closed through state, like every other way out, so it unmounts the same way.
        e.preventDefault();
        onClose();
      }}
      onClose={(e) => {
        // The browser may still close it (a second Esc in a row): follow it.
        if (e.target !== e.currentTarget) return;
        release();
        onClose();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-surface p-0 text-text open:flex open:animate-drawer-in-right open:flex-col"
    >
      <div ref={frame} className={FRAME} />
      {/* Holds the toasts and the floating bubbles (LayerPortal) while this is the innermost open modal. */}
      <div ref={slot} />
    </dialog>
  );
}
