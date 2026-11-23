import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { decimalMark } from "@/shared/format";
import { useSetReading } from "./api";
import { formatQuantity, parseQuantity, sameQuantity } from "./quantity";

/** The compact outlined box (UX §3.3): always outlined, since an empty one is the invitation. */
const BOX =
  "min-h-8 w-full rounded-md border border-input bg-surface px-2 text-sm tabular-nums text-text transition-colors hover:border-text-muted focus-visible:border-primary aria-[invalid=true]:border-danger [@media(pointer:coarse)]:min-h-10";

/**
 * One month's reading, typed (UX §3.3). It commits on blur and on Enter, only when the value
 * changed, one request per commit, queued behind the cell's earlier one so the last write
 * wins. Errors are the table's to show, under it, named by the month: this cell reports them
 * through `onError` and points at them with `errorId`.
 */
export function UsedInput({
  categoryId,
  month,
  value,
  label,
  invalid,
  errorId,
  onError,
  onSaved,
  layout,
}: {
  categoryId: string;
  /** "YYYY-MM". */
  month: string;
  /** The stored reading, or null. */
  value: string | null;
  /** "Used in March 2026, kWh". */
  label: string;
  /** The table shows an error for this cell. */
  invalid: boolean;
  errorId: string;
  /** The message to show under the table, or null to clear this cell's. */
  onError: (message: string | null) => void;
  onSaved: () => void;
  layout: "across" | "down";
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const sep = decimalMark(locale) === "," ? "," : ".";
  const setReading = useSetReading();
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() =>
    value === null ? "" : formatQuantity(value, locale),
  );
  const [saving, setSaving] = useState(0);
  const [flash, setFlash] = useState(false);
  // What the server holds, or will once the commits in flight land: a commit equal to it
  // sends nothing (Enter, then the blur after it, is one save).
  const baseline = useRef(value);
  const stored = useRef(value);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const selectAfter = useRef(false);

  // A new stored value (the refetch after a save, the household's number format arriving)
  // shows, unless the person is typing in this box.
  useEffect(() => {
    stored.current = value;
    baseline.current = value;
    if (document.activeElement !== ref.current)
      setText(value === null ? "" : formatQuantity(value, locale));
  }, [value, locale]);

  // Enter keeps focus and selects what it saved, so a second Enter does nothing.
  useLayoutEffect(() => {
    if (!selectAfter.current) return;
    selectAfter.current = false;
    ref.current?.select();
  });

  function send(next: string | null) {
    setSaving((n) => n + 1);
    queue.current = queue.current
      .then(() =>
        setReading.mutateAsync({ categoryId, month, consumption: next }),
      )
      .then(
        () => {
          onSaved();
          setFlash(true);
        },
        (e: unknown) => {
          // The server keeps what it had: the next commit of this text retries.
          if (baseline.current === next) baseline.current = stored.current;
          onError(
            t("utilities.input.saveFailed", { error: errorMessage(e, t) }),
          );
        },
      )
      .finally(() => setSaving((n) => n - 1));
  }

  function commit() {
    const parsed = parseQuantity(text, sep);
    if (!parsed.ok) {
      onError(
        t(
          parsed.error === "decimals"
            ? "utilities.input.decimals"
            : "utilities.input.invalid",
        ),
      );
      return;
    }
    const next = parsed.value;
    setText(next === null ? "" : formatQuantity(next, locale));
    if (invalid) onError(null);
    if (sameQuantity(next, baseline.current)) return;
    baseline.current = next;
    send(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
      selectAfter.current = true;
      e.currentTarget.select();
    } else if (e.key === "Escape") {
      e.preventDefault();
      const back = baseline.current;
      setText(back === null ? "" : formatQuantity(back, locale));
      if (invalid) onError(null);
    }
  }

  return (
    <div
      // Right-aligned down a column; across, centred under its month's bar (UX §5.3).
      className={`relative ${layout === "down" ? "ml-auto max-w-20" : "mx-auto max-w-[4.5rem]"}`}
    >
      <input
        ref={ref}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        enterKeyHint="done"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        aria-busy={saving > 0 || undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        onAnimationEnd={() => setFlash(false)}
        // Across, centred like Paid and Per unit under it; down, right-aligned down the column.
        className={`${BOX} ${layout === "down" ? "text-right" : "text-center"} ${flash ? "motion-safe:animate-value-flash" : ""}`}
      />
      {saving > 0 && (
        <Loader2
          aria-hidden="true"
          className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 animate-spin text-text-muted"
        />
      )}
    </div>
  );
}
