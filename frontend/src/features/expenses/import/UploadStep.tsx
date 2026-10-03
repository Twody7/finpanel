import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { ImportPreview } from "../api";
import type { Choices } from "./wizardState";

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
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium">
          {t("expenses.import.file")}
        </label>
        <input
          id={id}
          type="file"
          accept=".xlsx,.csv"
          disabled={busy}
          className="w-full max-w-sm text-sm file:mr-3 file:rounded-md file:border file:border-text-muted/30 file:bg-surface file:px-3 file:py-1.5 file:text-sm file:text-text"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
          }}
        />
      </div>
      {error && (
        <div
          role="alert"
          className="max-w-prose rounded bg-negative/10 p-3 text-sm text-negative"
        >
          {error}
        </div>
      )}
      {preview?.kind === "xlsx" && preview.sheets.length > 1 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            {t("expenses.import.sheets")}
          </legend>
          {preview.sheets.map((s) => (
            <label key={s.name} className="flex items-center gap-2 text-sm">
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
