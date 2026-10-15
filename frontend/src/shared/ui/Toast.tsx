import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { Button } from "./Button";
import { subscribeModalSlots, topModalSlot } from "./modalLayer";

type ToastKind = "success" | "error" | "info";
/** An optional action, e.g. the Undo that restores a category just archived; shown as a small
 *  bordered button under the message. */
type ToastAction = { label: string; onClick: () => void };
type ToastInput = {
  kind: ToastKind;
  message: string;
  action?: ToastAction;
  /** A second choice beside the first, e.g. Remember next to Undo. */
  secondaryAction?: ToastAction;
  /** Toasts with the same kind and message collapse into one unless their keys differ. */
  dedupeKey?: string;
};
type Toast = ToastInput & { id: number };
type ToastApi = { push: (t: ToastInput) => void };

const ToastContext = createContext<ToastApi | null>(null);

const TIMEOUT_MS = 5000;
/** More than this on screen at once stops being feedback; the oldest polite one gives way. */
const MAX_VISIBLE = 3;

// A toast is a surface card whose icon carries the tone: a full coloured fill made every
// confirmation shout, and no fill colour suits white text in both themes.
const tone: Record<ToastKind, { Icon: typeof Info; icon: string }> = {
  success: { Icon: CheckCircle2, icon: "text-success" },
  error: { Icon: AlertCircle, icon: "text-danger" },
  info: { Icon: Info, icon: "text-info" },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback(
    (id: number) => setToasts((prev) => prev.filter((x) => x.id !== id)),
    [],
  );
  const push = useCallback((t: ToastInput) => {
    const id = Date.now() + Math.random();
    // Saving a settings group issues one request per dirty field; showing "Saved" once per
    // request would stack three identical toasts, so an identical one already on screen wins. A caller whose toasts carry different actions
    // (e.g. one Undo per entry) sets `dedupeKey` to keep them apart.
    setToasts((prev) =>
      prev.some(
        (x) =>
          x.kind === t.kind &&
          x.message === t.message &&
          x.dedupeKey === t.dedupeKey,
      )
        ? prev
        : [...prev, { id, ...t }],
    );
  }, []);
  const api = useMemo(() => ({ push }), [push]);
  // The stack renders into one element of its own, moved into the innermost open modal
  // dialog while there is one (outside it the page is inert) and back to the end of the page
  // after. Moving that element, rather than portalling somewhere else, keeps every toast
  // mounted: a toast still showing when its dialog closes stays, with its time left.
  const [host] = useState(() => {
    const el = document.createElement("div");
    // Lets a test tell a dialog's own status line from the toasts' live region inside it.
    el.dataset.toasts = "";
    return el;
  });
  const modal = useSyncExternalStore(subscribeModalSlots, topModalSlot);
  // A control inside the stack that had the focus when the slots changed. Moving the stack
  // (or removing the dialog around it) takes the focus away without a blur, so it is put back
  // on that control after the move, and each toast checks again whether it holds the focus.
  const refocus = useRef<HTMLElement | null>(null);
  const [moves, setMoves] = useState(0);
  useLayoutEffect(
    () =>
      // Called as a slot is released, before React removes its dialog from the page.
      subscribeModalSlots(() => {
        const el = document.activeElement;
        if (el instanceof HTMLElement && host.contains(el))
          refocus.current = el;
      }),
    [host],
  );
  useLayoutEffect(() => {
    (modal ?? document.body).appendChild(host);
    const el = refocus.current;
    refocus.current = null;
    if (el && host.contains(el) && document.activeElement !== el)
      el.focus({ preventScroll: true });
    setMoves((n) => n + 1);
  }, [modal, host]);
  useLayoutEffect(() => () => host.remove(), [host]);
  const errors = toasts.filter((t) => t.kind === "error");
  const polite = toasts
    .filter((t) => t.kind !== "error")
    .slice(-Math.max(MAX_VISIBLE - errors.length, 1));
  return (
    <ToastContext.Provider value={api}>
      {children}
      {/* pointer-events-none on the stack, auto on each toast: the live regions sit over the
          bottom-right corner permanently and must not swallow clicks meant for the page. A
          docked SidePanel sets --side-panel-w, so the stack sits over the page beside it
          rather than over the panel's footer; inside a modal (over the whole window) it
          keeps to the window's corner. */}
      {createPortal(
        <div
          data-toast-stack=""
          className={`pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:bottom-6 sm:items-end ${modal ? "sm:right-6" : "sm:right-[calc(var(--side-panel-w,0px)_+_1.5rem)]"}`}
        >
          {/* Errors interrupt; everything else waits its turn. */}
          <div role="status" aria-live="polite" className="flex flex-col gap-2">
            {polite.map((t) => (
              <ToastItem
                key={t.id}
                toast={t}
                onDismiss={dismiss}
                moves={moves}
              />
            ))}
          </div>
          {/* aria-live rather than role="alert": an always-mounted alert region would claim
            the "alert" role in every page's accessibility tree even while empty. */}
          <div aria-live="assertive" className="flex flex-col gap-2">
            {errors.map((t) => (
              <ToastItem
                key={t.id}
                toast={t}
                onDismiss={dismiss}
                moves={moves}
              />
            ))}
          </div>
        </div>,
        host,
      )}
    </ToastContext.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
  moves,
}: {
  toast: Toast;
  onDismiss: (id: number) => void;
  /** Counts the stack's moves: after each, whether the toast holds the focus is read again. */
  moves: number;
}) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const self = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // A move can take the focus without a blur: never stay paused for focus it lost.
    setFocused(!!self.current?.contains(document.activeElement));
  }, [moves]);
  // Hovering or focusing a toast holds it open, and what is left of the five seconds
  // resumes afterwards rather than starting again. An error stays until it is dismissed:
  // something that went wrong must not vanish while the person is still reading it.
  const remaining = useRef(TIMEOUT_MS);
  const latest = useRef(onDismiss);
  latest.current = onDismiss;
  const sticky = toast.kind === "error";
  useEffect(() => {
    if (paused || sticky) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => latest.current(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - startedAt;
    };
  }, [paused, sticky, toast.id]);
  const { Icon, icon } = tone[toast.kind];
  const actions = [toast.action, toast.secondaryAction].filter(
    (a): a is ToastAction => !!a,
  );
  // The entrance plays once: moving the stack into or out of a dialog re-inserts it, which
  // would otherwise replay the animation on every toast.
  const [entered, setEntered] = useState(false);

  return (
    <div
      ref={self}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={() => setFocused(false)}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setEntered(true);
      }}
      className={`pointer-events-auto grid w-full max-w-sm ${entered ? "" : "animate-toast-in "}grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 rounded-lg border border-border bg-surface py-3 pl-4 pr-2 text-sm text-text shadow-md sm:w-96`}
    >
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 ${icon}`} />
      <span className="min-w-0 pt-px">{toast.message}</span>
      <button
        type="button"
        aria-label={t("common.dismiss")}
        onClick={() => onDismiss(toast.id)}
        className="-my-1 rounded-md p-1.5 text-text-muted hover:bg-surface-subtle hover:text-text"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
      {/* The actions are bordered buttons on a line of their own: beside the message, two of
          them squeezed it to a sliver in the 384px toast. The row runs under the close button
          and stops as far from the edge as the icon does on the left. */}
      {actions.length > 0 && (
        <div className="col-span-2 col-start-2 mt-2 flex flex-wrap justify-end gap-2 pr-2">
          {actions.map((a) => (
            <Button
              key={a.label}
              variant="secondary"
              size="sm"
              onClick={() => {
                a.onClick();
                onDismiss(toast.id);
              }}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
