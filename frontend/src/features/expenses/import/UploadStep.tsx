import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import type { ImportPreview } from "../api";
import type { Choices } from "./wizardState";

// The browser's own "Choose file" button, drawn as a secondary Button so it reads as the
// action it is; the file name beside it stays quiet.
export const FILE_INPUT =
  "w-full max-w-md cursor-pointer text-sm text-text-muted disabled:cursor-not-allowed disabled:opacity-55 file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:text-sm file:font-medium file:text-text file:transition-colors hover:file:border-input hover:file:bg-surface-subtle";

/** One option in a list of checkboxes or radios: a comfortable row, 44px under a finger. */
export const OPTION_ROW =
  "flex min-h-9 cursor-pointer items-center gap-3 text-sm text-text [@media(pointer:coarse)]:min-h-11";

type Props = {
  /** Bumped after a refused or failed file: the input is remounted empty. */
  inputKey: number;
  /** Set with a fresh input: focus it once, then call onRefocused. */
  refocus: boolean;
  onRefocused: () => void;
  preview: ImportPreview | null;
  choices: Choices;
  busy: boolean;
  error: string | null;
  onFile: (file: File) => void;
  onToggleSheet: (name: string, include: boolean) => void;
};

export function UploadStep({
  inputKey,
  refocus,
  onRefocused,
  preview,
  choices,
  busy,
  error,
  onFile,
  onToggleSheet,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  // Remounting the input drops focus to the page (as does leaving Check the grid after a failed
  // re-read). Give it back to the one control the message asks for, once per fresh input: a
  // later Back to this step (focus on the page after a mouse click in Safari or Firefox) is not
  // a failure. Never away from a control that has it: only when focus sits on the page or a
  // container around the input.
  useEffect(() => {
    if (!refocus) return;
    onRefocused();
    const active = document.activeElement;
    const lost = !active || (!!input.current && active.contains(input.current));
    if (lost) input.current?.focus();
  }, [refocus, inputKey, onRefocused]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium text-text">
          {t("expenses.import.file")}
        </label>
        <input
          key={inputKey}
          ref={input}
          id={id}
          type="file"
          accept=".xlsx,.csv"
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          className={FILE_INPUT}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
          }}
        />
      </div>
      {error && (
        // Keyed like the input, so the same refusal twice is a new live region, announced again.
        <Alert
          key={inputKey}
          id={errorId}
          tone="danger"
          role="alert"
          className="max-w-prose"
        >
          {error}
        </Alert>
      )}
      {preview?.kind === "xlsx" && preview.sheets.length > 1 && (
        <fieldset className="flex flex-col">
          <legend className="mb-1 text-sm font-medium text-text">
            {t("expenses.import.sheets")}
          </legend>
          {preview.sheets.map((s) => (
            <label key={s.name} className={OPTION_ROW}>
              <input
                type="checkbox"
                checked={choices[s.name]?.include ?? false}
                onChange={(e) => onToggleSheet(s.name, e.target.checked)}
              />
              {s.name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
