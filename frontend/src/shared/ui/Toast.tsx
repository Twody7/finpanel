import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type ToastKind = "success" | "error" | "info";
type Toast = { id: number; kind: ToastKind; message: string };
type ToastApi = { push: (t: { kind: ToastKind; message: string }) => void };

const ToastContext = createContext<ToastApi | null>(null);

const tone: Record<ToastKind, string> = {
  success: "bg-positive text-on-positive",
  error: "bg-negative text-on-negative",
  info: "bg-surface-muted text-text",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: { kind: ToastKind; message: string }) => {
    const id = Date.now() + Math.random();
    // Saving a settings group issues one request per dirty field; showing "Saved" once per
    // request would stack three identical toasts, so an identical one already on screen wins.
    // (A timer for a toast that was deduped away simply finds nothing to remove.)
    setToasts((prev) =>
      prev.some((x) => x.kind === t.kind && x.message === t.message)
        ? prev
        : [...prev, { id, ...t }],
    );
    setTimeout(
      () => setToasts((prev) => prev.filter((x) => x.id !== id)),
      5000,
    );
  }, []);
  const api = useMemo(() => ({ push }), [push]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-4 right-4 flex flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded px-4 py-2 text-sm shadow ${tone[t.kind]}`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
