import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SettingView } from "./useSettings";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Badge } from "@/shared/ui/Badge";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Switch } from "@/shared/ui/Switch";

type Props = {
  item: SettingView;
  draft: string | undefined;
  replacing: boolean;
  error?: string;
  onDraft: (v: string) => void;
  onReplace: () => void;
  onCancelReplace: () => void;
  onClear: () => void;
};

export function SettingField({
  item,
  draft,
  replacing,
  error,
  onDraft,
  onReplace,
  onCancelReplace,
  onClear,
}: Props) {
  const { t } = useTranslation();
  const label = t(item.label_key);
  const fieldId = `setting-${item.key}`;
  const [fileName, setFileName] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (item.is_secret) {
    if (item.is_set && !replacing) {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">{label}</span>
          <Badge tone="positive">{t("settings.configured")}</Badge>
          <span className="text-xs text-text-muted">
            {t("settings.secretHint", { hint: item.hint ?? "" })}
          </span>
          {/* Pushed to the track's right edge: label-left / actions-right, like
              ConnectionGroup and the 2FA card already do. Without ml-auto the cluster's end
              x tracked the label's length, so it landed at a different x in every column. */}
          <div className="ml-auto flex items-center gap-3">
            <Button variant="ghost" onClick={onReplace}>
              {t("settings.replace")}
            </Button>
            {/* Clearing deletes the stored secret for good: confirm it, and style it as what
                it is rather than as another quiet ghost button. */}
            <Button variant="danger" onClick={() => setConfirmClear(true)}>
              {t("settings.clear")}
            </Button>
          </div>
          <ConfirmDialog
            open={confirmClear}
            title={t("settings.clearTitle", { label })}
            body={t("settings.clearWarning")}
            confirmLabel={t("settings.clear")}
            onCancel={() => setConfirmClear(false)}
            onConfirm={() => {
              setConfirmClear(false);
              onClear();
            }}
          />
        </div>
      );
    }
    if (item.type === "pem") {
      // In replace mode the editor is what the Replace button promised: opening it collapsed
      // made that button look like it had done nothing.
      return (
        <details
          open={replacing || undefined}
          className="rounded border border-text-muted/20 p-3"
        >
          <summary className="cursor-pointer text-sm font-medium">
            {t("settings.eb.manualEntry")}
          </summary>
          <div className="mt-3 flex flex-col gap-2">
            <label htmlFor={fieldId} className="text-sm font-medium">
              {label}
            </label>
            <textarea
              id={fieldId}
              value={draft ?? ""}
              onChange={(e) => onDraft(e.target.value)}
              className="w-full max-w-xl min-h-40 rounded border border-text-muted/30 bg-surface px-3 py-2 font-mono text-sm outline-none focus:border-accent"
            />
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pem,.key,.txt"
                className="hidden"
                aria-label={t("settings.uploadPem")}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setFileName(file.name);
                  const reader = new FileReader();
                  reader.onload = () => onDraft(String(reader.result ?? ""));
                  reader.readAsText(file);
                }}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => fileInputRef.current?.click()}
              >
                {t("settings.uploadPem")}
              </Button>
              <span className="text-xs text-text-muted">
                {fileName ?? t("settings.noFile")}
              </span>
              {replacing && (
                <Button type="button" variant="ghost" onClick={onCancelReplace}>
                  {t("common.cancel")}
                </Button>
              )}
            </div>
          </div>
        </details>
      );
    }
    return (
      <div className="flex flex-col items-start gap-2">
        <Input
          className="w-full max-w-xl"
          autoComplete="new-password"
          name={`setting-${item.key}`}
          label={label}
          type="password"
          value={draft ?? ""}
          onChange={(e) => onDraft(e.target.value)}
        />
        {replacing && (
          <Button type="button" variant="ghost" onClick={onCancelReplace}>
            {t("common.cancel")}
          </Button>
        )}
      </div>
    );
  }

  if (item.type === "boolean") {
    const checked =
      draft !== undefined ? draft === "true" : Boolean(item.value);
    return (
      <div className="flex flex-col gap-1">
        <Switch
          checked={checked}
          onChange={(next) => onDraft(String(next))}
          label={label}
        />
        {error && (
          <p role="alert" className="text-xs text-negative">
            {error}
          </p>
        )}
      </div>
    );
  }

  if (item.type === "integer") {
    return (
      <Input
        className="w-32"
        autoComplete="off"
        name={`setting-${item.key}`}
        label={label}
        type="number"
        inputMode="numeric"
        value={draft ?? String(item.value ?? "")}
        onChange={(e) => onDraft(e.target.value)}
        error={error}
      />
    );
  }

  return (
    <Input
      className="w-full max-w-xl"
      autoComplete="off"
      name={`setting-${item.key}`}
      label={label}
      value={draft ?? String(item.value ?? "")}
      onChange={(e) => onDraft(e.target.value)}
      error={error}
    />
  );
}
