import { Fragment, useEffect, useId, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { Button } from "./Button";
import { FieldError } from "./field";

/**
 * The URL with a break opportunity after each path "/" (never inside "//"), so a narrow
 * column wraps it between segments instead of mid-word. Display only: Copy uses the string.
 */
export function withSlashBreaks(url: string) {
  return url.split(/(?<=\/)(?!\/)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

type Props = {
  /** Exactly what Copy puts on the clipboard. */
  value: string;
  /** The Copy button's accessible name, e.g. "Copy redirect URL"; it reads "Copy" on screen. */
  copyLabel: string;
  /**
   * - `short` (default): one monospaced value with Copy beside it, wrapping at "/";
   * - `code`: a block such as a certificate, scrolling inside its box, Copy under it;
   * - `text`: prose to paste somewhere, wrapping, Copy under it;
   * - `display`: a short code to read and type elsewhere (a device code), large and
   *   selectable as a whole, with Copy beside it (under it when narrow); Copy is described by
   *   the value, so a screen reader hears the code with the button.
   */
  kind?: "short" | "code" | "text" | "display";
  /** A visible label above the value. */
  label?: string;
  /** The Copy button, for a dialog that puts focus on it. */
  buttonRef?: Ref<HTMLButtonElement>;
};

const FEEDBACK_MS = 2000;

/**
 * One way to copy a value the person pastes somewhere else. The button reads "Copied" with a
 * check for two seconds (announced politely); a clipboard the browser refuses says so under
 * the value, which stays on screen to select by hand.
 */
export function CopyValue({
  value,
  copyLabel,
  kind = "short",
  label,
  buttonRef,
}: Props) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const labelId = useId();
  const valueId = useId();
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
      timer.current = setTimeout(() => setState("idle"), FEEDBACK_MS);
    } catch {
      setState("failed");
    }
  }

  const copied = state === "copied";
  const button = (
    <Button
      ref={buttonRef}
      type="button"
      variant="secondary"
      size="sm"
      className="shrink-0"
      icon={
        copied ? (
          <Check aria-hidden="true" className="h-4 w-4" />
        ) : (
          <Copy aria-hidden="true" className="h-4 w-4" />
        )
      }
      // The name stays put; the live region below says it worked.
      aria-label={copyLabel}
      aria-describedby={kind === "display" ? valueId : undefined}
      onClick={() => void copy()}
    >
      {copied ? t("common.copied") : t("common.copy")}
    </Button>
  );
  const feedback = (
    <>
      <span aria-live="polite" className="sr-only">
        {copied ? t("common.copied") : ""}
      </span>
      {state === "failed" && <FieldError>{t("common.copyFailed")}</FieldError>}
    </>
  );
  const heading = label && (
    <p id={labelId} className="text-sm font-medium text-text">
      {label}
    </p>
  );

  if (kind === "display") {
    return (
      <div className="flex min-w-0 flex-col items-start gap-1.5">
        {heading}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
          <code
            id={valueId}
            className="min-w-0 select-all break-all rounded-md bg-surface-subtle px-3 py-2 font-mono text-2xl font-semibold tracking-widest text-text sm:text-3xl"
          >
            {value}
          </code>
          {button}
        </div>
        {feedback}
      </div>
    );
  }

  if (kind === "short") {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        {heading}
        {/* Body-colour text: muted text on this fill falls short of AA. */}
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md bg-surface-subtle py-1.5 pl-3 pr-1.5">
          <code className="min-w-0 flex-1 break-words font-mono text-xs text-text">
            {withSlashBreaks(value)}
          </code>
          {button}
        </div>
        {feedback}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {heading}
      {kind === "code" ? (
        // Scrolls inside its own box: a certificate's lines never widen the column.
        <pre
          tabIndex={0}
          aria-labelledby={label ? labelId : undefined}
          aria-label={label ? undefined : copyLabel}
          className="max-h-48 w-full overflow-auto whitespace-pre rounded-md bg-surface-subtle p-3 font-mono text-xs text-text"
        >
          {value}
        </pre>
      ) : (
        <p className="w-full whitespace-pre-line rounded-md bg-surface-subtle p-3 text-sm text-text">
          {value}
        </p>
      )}
      {button}
      {feedback}
    </div>
  );
}
