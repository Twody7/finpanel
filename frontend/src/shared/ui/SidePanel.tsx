import {
  forwardRef,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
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
  useImperativeHandle(ref, () => ({ focus: () => closeRef.current?.focus() }));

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
      closeRef.current?.focus();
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
    }
    wasOpen.current = open;
  }, [open]);

  // Switching between docked and sheet while open swaps the element: keep focus inside.
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    if (firstLayout.current) {
      firstLayout.current = false;
      return;
    }
    const active = document.activeElement;
    if (open && (!active || active === document.body))
      closeRef.current?.focus();
  }, [docked, open]);

  if (!open) return null;

  const header = (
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
  );
  const body = (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
      {children}
    </div>
  );
  const foot = footer && (
    // The bottom inset keeps the buttons clear of a phone's home indicator.
    <div className="shrink-0 border-t border-border bg-surface px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5">
      {footer}
    </div>
  );

  return docked ? (
    <Docked titleId={titleId} onClose={onClose}>
      {header}
      {body}
      {foot}
    </Docked>
  ) : (
    <Sheet titleId={titleId} onClose={onClose}>
      {header}
      {body}
      {foot}
    </Sheet>
  );
});

function Docked({
  titleId,
  onClose,
  children,
}: {
  titleId: string;
  onClose: () => void;
  children: ReactNode;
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

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    // A dialog opened from inside the panel (an enlarged screenshot) handles its own Esc.
    if ((e.target as Element).closest("dialog")) return;
    onClose();
  };

  return (
    <aside
      role="complementary"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      // Sticky at full height beside the page: border-led, no shadow, as a docked surface.
      // The width is DOCKED_WIDTH, spelled out for Tailwind.
      className="sticky top-0 flex h-dvh w-[clamp(22rem,30vw,36rem)] shrink-0 flex-col self-start border-l border-border bg-surface text-text"
    >
      {children}
    </aside>
  );
}

function Sheet({
  titleId,
  onClose,
  children,
}: {
  titleId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A layout effect, so the sheet is open before the toasts move into it (below), and
  // before the panel's own effect (a parent's runs after) notes the opener and focuses the
  // close button inside it.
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
      {children}
      {/* Filled by ToastProvider while this is the innermost open modal. */}
      <div ref={slot} />
    </dialog>
  );
}
