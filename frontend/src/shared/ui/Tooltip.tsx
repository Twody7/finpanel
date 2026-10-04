import {
  cloneElement,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY_MS = 400;

/**
 * A short label beside an icon-only control, for sighted mouse and keyboard users alike:
 * after a moment's hover, or at once on keyboard focus; it stays while hovered and Esc
 * dismisses it (WCAG 1.4.13). It is decoration for assistive tech - the control's own
 * aria-label already carries the same words - and renders into <body>, so a clipping or
 * transformed parent (the rail) can neither cut it off nor move it.
 */
export function Tooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const show = () => {
    const r = anchor.current?.getBoundingClientRect();
    if (r) setAt({ x: r.right + 8, y: r.top + r.height / 2 });
  };
  const hide = () => {
    clearTimeout(timer.current);
    setAt(null);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAt(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [at]);

  const trigger = cloneElement(children, {
    ref: (el: HTMLElement | null) => {
      anchor.current = el;
    },
    onMouseEnter: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(show, SHOW_DELAY_MS);
    },
    onMouseLeave: hide,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      let keyboard = true;
      try {
        keyboard = e.currentTarget.matches(":focus-visible");
      } catch {
        /* selector unsupported */
      }
      if (keyboard) show();
    },
    onBlur: hide,
    onClick: (e: unknown) => {
      hide();
      (children.props as { onClick?: (e: unknown) => void }).onClick?.(e);
    },
  });

  return (
    <>
      {trigger}
      {at &&
        createPortal(
          <span
            aria-hidden="true"
            style={{ left: at.x, top: at.y }}
            className="pointer-events-none fixed z-[60] -translate-y-1/2 animate-toast-in whitespace-nowrap rounded-md bg-brand-navy px-2 py-1 text-xs font-medium text-on-primary shadow-md dark:bg-surface-subtle dark:text-text"
          >
            {label}
          </span>,
          document.body,
        )}
    </>
  );
}
