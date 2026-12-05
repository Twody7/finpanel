import {
  cloneElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
  type Ref,
} from "react";
import { LayerPortal } from "./LayerPortal";

const SHOW_DELAY_MS = 400;
const GAP = 8;

// Whether the person last used the keyboard. Focus a page moves by itself (a list focusing
// its first row on load) matches :focus-visible before any key is pressed; a tooltip opens on
// focus only once the keyboard has been used, and a pointer press puts that back.
let keyboardUsed = false;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", () => (keyboardUsed = true), true);
  document.addEventListener("pointerdown", () => (keyboardUsed = false), true);
  document.addEventListener("mousedown", () => (keyboardUsed = false), true);
}

type ChildProps = {
  onMouseEnter?: (e: MouseEvent<HTMLElement>) => void;
  onMouseMove?: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (e: MouseEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
};

/** Hands the element to both the tooltip and whoever else holds a ref to it. */
function setRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as { current: T }).current = value;
}

/**
 * A short label beside an icon-only control, for sighted mouse and keyboard users alike:
 * after a moment's hover, or at once on keyboard focus; it stays while hovered and Esc
 * dismisses it (WCAG 1.4.13). It is decoration for assistive tech - the control's own
 * aria-label (or an aria-describedby) already carries the same words - and renders into the
 * innermost open modal's slot, else the end of the page, so a clipping or transformed parent
 * (the rail, a table cell) can neither cut it off nor move it.
 *
 * `side` puts it to the right of the element (the rail's controls) or centred above it (an
 * element inside a row). `hoverOnly` is for a non-focusable element, such as a badge inside a
 * button, whose words reach the keyboard some other way. `follow` (with side "top") puts it
 * over the pointer rather than the element's middle, for a wide target such as a chart bar.
 * The wrapped element keeps its own ref and handlers. Focus opens it only after a key press
 * (never on focus the page moved by itself), and it follows its element when the page or a
 * list scrolls.
 */
export function Tooltip({
  label,
  children,
  side = "right",
  hoverOnly = false,
  follow = false,
}: {
  label: string;
  children: ReactElement;
  side?: "right" | "top";
  hoverOnly?: boolean;
  follow?: boolean;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const own = children.props as ChildProps;
  // React 18 keeps an element's ref beside its props.
  const ownRef = (children as { ref?: Ref<HTMLElement> }).ref;

  const pointer = useRef<number | null>(null);
  const show = () => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const x =
      follow && pointer.current !== null
        ? pointer.current
        : r.left + r.width / 2;
    setAt(
      side === "top"
        ? { x, y: r.top - GAP }
        : { x: r.right + GAP, y: r.top + r.height / 2 },
    );
  };
  const showRef = useRef(show);
  showRef.current = show;
  const hide = () => {
    clearTimeout(timer.current);
    setAt(null);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = at !== null;
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAt(null);
    document.addEventListener("keydown", onKey);
    // Fixed to the window: a scroll anywhere (the page, a scrolling list) would leave it
    // behind, over whatever moved under it.
    const onScroll = () => showRef.current();
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [shown]);
  // Centred above an element near the window's edge, a wide tip would hang off the screen:
  // slide it back inside, keeping the gutter.
  useLayoutEffect(() => {
    if (!at || side !== "top" || !tip.current) return;
    const half = tip.current.offsetWidth / 2;
    const x = Math.min(
      Math.max(at.x, half + GAP),
      window.innerWidth - half - GAP,
    );
    if (x !== at.x) setAt({ ...at, x });
  }, [at, side]);

  const trigger = cloneElement(children, {
    ref: (el: HTMLElement | null) => {
      anchor.current = el;
      setRef(ownRef, el);
    },
    onMouseEnter: (e: MouseEvent<HTMLElement>) => {
      pointer.current = e.clientX;
      clearTimeout(timer.current);
      timer.current = setTimeout(show, SHOW_DELAY_MS);
      own.onMouseEnter?.(e);
    },
    onMouseMove: (e: MouseEvent<HTMLElement>) => {
      if (follow) {
        pointer.current = e.clientX;
        // Already showing: keep it over the pointer as it moves along.
        setAt((at) => (at ? { ...at, x: e.clientX } : at));
      }
      own.onMouseMove?.(e);
    },
    onMouseLeave: (e: MouseEvent<HTMLElement>) => {
      hide();
      own.onMouseLeave?.(e);
    },
    ...(hoverOnly
      ? {}
      : {
          onFocus: (e: FocusEvent<HTMLElement>) => {
            let keyboard = true;
            try {
              keyboard = e.currentTarget.matches(":focus-visible");
            } catch {
              /* selector unsupported */
            }
            if (keyboard && keyboardUsed) show();
            own.onFocus?.(e);
          },
          onBlur: (e: FocusEvent<HTMLElement>) => {
            hide();
            own.onBlur?.(e);
          },
        }),
    onClick: (e: MouseEvent<HTMLElement>) => {
      hide();
      own.onClick?.(e);
    },
  });

  return (
    <>
      {trigger}
      {at && (
        <LayerPortal>
          <span
            ref={tip}
            aria-hidden="true"
            style={{ left: at.x, top: at.y }}
            // Sized to its words up to 20rem, then wrapping: a sentence never runs off screen.
            className={`pointer-events-none fixed z-[60] w-max max-w-xs animate-fade-in rounded-md bg-brand-navy px-2 py-1 text-xs font-medium text-on-primary shadow-md dark:bg-surface-subtle dark:text-text ${
              side === "top"
                ? "-translate-x-1/2 -translate-y-full"
                : "-translate-y-1/2"
            }`}
          >
            {label}
          </span>
        </LayerPortal>
      )}
    </>
  );
}
