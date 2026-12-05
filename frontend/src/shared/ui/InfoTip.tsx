import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Info } from "lucide-react";
import { LayerPortal } from "./LayerPortal";

const SHOW_DELAY_MS = 300;
const GRACE_MS = 150;
const GAP = 8;

/**
 * A toggletip: a sentence of context behind an ⓘ (or behind a figure, as its children), for
 * mouse, keyboard and touch alike. `Tooltip` is decoration for a label the control already
 * carries; this one holds the message itself, so:
 *
 * - screen readers hear it on reaching the trigger, through `aria-describedby` on an sr-only
 *   copy that is always there; the visible bubble is `aria-hidden`, so it is never read twice;
 * - it opens on hover (after a moment), at once on keyboard focus, and a click or tap pins it;
 * - it stays while the pointer is on the trigger or the bubble, and closes on Esc, on a click
 *   outside, on a second click, or once the pointer has left both (WCAG 1.4.13);
 * - the ⓘ's hit area is 24px (WCAG 2.5.8).
 *
 * The bubble renders into the innermost open modal's slot, else the end of the page, above
 * the trigger and centred, kept inside the window, and below the trigger when there is no
 * room above: it never covers it.
 */
export function InfoTip({
  tip,
  label,
  tone = "muted",
  children,
}: {
  /** The message: short, one to three lines. */
  tip: ReactNode;
  /** The ⓘ's accessible name (an icon trigger only: children name themselves). */
  label?: string;
  /** The ⓘ's colour: "warning" when something is not quite right. */
  tone?: "warning" | "muted";
  /** Trigger content in place of the ⓘ, such as a figure. */
  children?: ReactNode;
}) {
  const descId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout>>();
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const open = pinned || hovered || focused;

  const clearTimers = useCallback(() => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
  }, []);
  const close = useCallback(() => {
    clearTimers();
    setPinned(false);
    setHovered(false);
    setFocused(false);
  }, [clearTimers]);
  useEffect(() => clearTimers, [clearTimers]);

  // Esc and a press outside both close it, whatever opened it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (!trigger.current?.contains(t) && !bubble.current?.contains(t))
        close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, close]);

  // Above the trigger and centred, inside the window's gutter; below when there's no room.
  useLayoutEffect(() => {
    if (!open) {
      setAt(null);
      return;
    }
    const place = () => {
      const r = trigger.current?.getBoundingClientRect();
      const b = bubble.current;
      if (!r || !b) return;
      const w = b.offsetWidth;
      const h = b.offsetHeight;
      const left = Math.min(
        Math.max(r.left + r.width / 2 - w / 2, GAP),
        Math.max(GAP, window.innerWidth - w - GAP),
      );
      const above = r.top - GAP - h;
      setAt({ left, top: above >= GAP ? above : r.bottom + GAP });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  // Mouse only: a touch's emulated hover would open it before the tap pins it.
  const enter = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearTimeout(hideTimer.current);
    if (!hovered) {
      clearTimeout(showTimer.current);
      showTimer.current = setTimeout(() => setHovered(true), SHOW_DELAY_MS);
    }
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setHovered(false), GRACE_MS);
  };
  const onFocus = (e: FocusEvent<HTMLButtonElement>) => {
    let keyboard = true;
    try {
      keyboard = e.currentTarget.matches(":focus-visible");
    } catch {
      /* selector unsupported */
    }
    if (keyboard) setFocused(true);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={children ? undefined : label}
        aria-describedby={descId}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onFocus={onFocus}
        onBlur={() => setFocused(false)}
        onClick={() => {
          if (pinned) close();
          else {
            clearTimers();
            setPinned(true);
          }
        }}
        className={
          children
            ? "cursor-help whitespace-nowrap underline decoration-dotted decoration-1 underline-offset-[3px]"
            : "-m-1 inline-flex shrink-0 items-center justify-center rounded-full p-1 transition-colors hover:bg-surface-subtle"
        }
      >
        {children ?? (
          <Info
            aria-hidden="true"
            className={`h-4 w-4 ${tone === "warning" ? "text-warning" : "text-text-muted"}`}
          />
        )}
      </button>
      <span id={descId} className="sr-only">
        {tip}
      </span>
      {open && (
        <LayerPortal>
          <span
            ref={bubble}
            data-infotip-bubble=""
            aria-hidden="true"
            onPointerEnter={enter}
            onPointerLeave={leave}
            style={
              at
                ? { left: at.left, top: at.top }
                : { left: 0, top: 0, visibility: "hidden" }
            }
            className="pointer-events-auto fixed z-[60] w-max max-w-xs animate-fade-in whitespace-normal rounded-md bg-brand-navy px-2.5 py-1.5 text-left text-xs font-medium text-on-primary shadow-md motion-reduce:animate-none dark:bg-surface-subtle dark:text-text dark:ring-1 dark:ring-border"
          >
            {tip}
          </span>
        </LayerPortal>
      )}
    </>
  );
}
