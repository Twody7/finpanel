import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

type ToastKind = "success" | "error" | "info";
/** An optional single action, e.g. the Undo that restores a category just archived. */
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

const tone: Record<ToastKind, string> = {
  success: "bg-positive text-on-positive",
  error: "bg-negative text-on-negative",
  info: "bg-surface-muted text-text",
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
  const polite = toasts.filter((t) => t.kind !== "error");
  const errors = toasts.filter((t) => t.kind === "error");
  return (
    <ToastContext.Provider value={api}>
      {children}
      {/* pointer-events-none on the stack, auto on each toast: the live regions sit over the
          bottom-right corner permanently and must not swallow clicks meant for the page. */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        {/* Errors interrupt; everything else waits its turn. */}
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          {polite.map((t) => (
            <ToastItem key={t.id} toast={t} onDismiss={dismiss} />
          ))}
        </div>
        {/* aria-live rather than role="alert": an always-mounted alert region would claim
            the "alert" role in every page's accessibility tree even while empty. */}
        <div aria-live="assertive" className="flex flex-col gap-2">
          {errors.map((t) => (
            <ToastItem key={t.id} toast={t} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: Toast;
  onDismiss: (id: number) => void;
}) {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  // Hovering or focusing a toast holds it open, and what is left of the five seconds
  // resumes afterwards rather than starting again.
  const remaining = useRef(TIMEOUT_MS);
  const latest = useRef(onDismiss);
  latest.current = onDismiss;
  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => latest.current(toast.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - startedAt;
    };
  }, [paused, toast.id]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className={`pointer-events-auto flex items-center gap-3 rounded px-4 py-2 text-sm shadow ${tone[toast.kind]}`}
    >
      <span>{toast.message}</span>
      {[toast.action, toast.secondaryAction].map(
        (a) =>
          a && (
            <button
              key={a.label}
              type="button"
              onClick={() => {
                a.onClick();
                onDismiss(toast.id);
              }}
              className="shrink-0 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
            >
              {a.label}
            </button>
          ),
      )}
      <button
        type="button"
        aria-label={t("common.dismiss")}
        onClick={() => onDismiss(toast.id)}
        className="-mr-1 shrink-0 rounded p-1 opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
      >
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
