import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import type { ImportPreview } from "../api";
import type { Choices } from "./wizardState";

// The browser's own "Choose file" button, drawn as a secondary Button so it reads as the
// action it is; the file name beside it stays quiet.
const FILE_INPUT =
  "w-full max-w-md cursor-pointer text-sm text-text-muted disabled:cursor-not-allowed disabled:opacity-55 file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:text-sm file:font-medium file:text-text file:transition-colors hover:file:border-input hover:file:bg-surface-subtle";

/** One option in a list of checkboxes or radios: a comfortable row, 44px under a finger. */
export const OPTION_ROW =
  "flex min-h-9 cursor-pointer items-center gap-3 text-sm text-text [@media(pointer:coarse)]:min-h-11";

type Props = {
  preview: ImportPreview | null;
  choices: Choices;
  busy: boolean;
  error: string | null;
  onFile: (file: File) => void;
  onToggleSheet: (name: string, include: boolean) => void;
};

export function UploadStep({
  preview,
  choices,
  busy,
  error,
  onFile,
  onToggleSheet,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium text-text">
          {t("expenses.import.file")}
        </label>
        <input
          id={id}
          type="file"
          accept=".xlsx,.csv"
          disabled={busy}
          className={FILE_INPUT}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
          }}
        />
      </div>
      {error && (
        <Alert tone="danger" role="alert" className="max-w-prose">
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
