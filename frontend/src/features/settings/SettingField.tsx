import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Upload } from "lucide-react";
import type { SettingView } from "./useSettings";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "./SettingGuide";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Badge } from "@/shared/ui/Badge";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { CONTROL, FieldError } from "@/shared/ui/field";
import { Switch } from "@/shared/ui/Switch";

type Props = {
  item: SettingView;
  draft: string | undefined;
  replacing: boolean;
  error?: string;
  onDraft: (v: string) => void;
  /** When the person leaves a text field: where its value is checked. */
  onBlur?: () => void;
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
  onBlur,
  onReplace,
  onCancelReplace,
  onClear,
}: Props) {
  const { t, i18n } = useTranslation();
  const label = t(item.label_key);
  // A line under a switch saying what it does, when the copy has one (`<label_key>_hint`).
  const hintKey = `${item.label_key}_hint`;
  const hint = i18n.exists(hintKey) ? t(hintKey) : undefined;
  const fieldId = `setting-${item.key}`;
  const [fileName, setFileName] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (item.is_secret) {
    if (item.is_set && !replacing) {
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm font-medium text-text">{label}</span>
          <Badge tone="success">{t("settings.configured")}</Badge>
          <span className="font-mono text-xs text-text-muted">
            {t("settings.secretHint", { hint: item.hint ?? "" })}
          </span>
          {/* Pushed to the track's right edge: label-left / actions-right, like
              ConnectionGroup and the 2FA card already do. Without ml-auto the cluster's end
              x tracked the label's length, so it landed at a different x in every column. */}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="secondary" onClick={onReplace}>
              {t("settings.replace")}
            </Button>
            {/* Clearing deletes the stored secret for good: confirm it, and style it as what
                it is rather than as another secondary button. */}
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
        <details open={replacing || undefined} className={DISCLOSURE}>
          <summary className={DISCLOSURE_SUMMARY}>
            <DisclosureChevron />
            {t("settings.eb.manualEntry")}
          </summary>
          <div className={`${DISCLOSURE_BODY} flex flex-col gap-3`}>
            <label htmlFor={fieldId} className="text-sm font-medium text-text">
              {label}
            </label>
            <textarea
              id={fieldId}
              value={draft ?? ""}
              onChange={(e) => onDraft(e.target.value)}
              className={`${CONTROL} min-h-40 w-full max-w-xl py-2 font-mono text-xs`}
            />
            <div className="flex flex-wrap items-center gap-2">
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
                icon={<Upload aria-hidden="true" className="h-4 w-4" />}
                onClick={() => fileInputRef.current?.click()}
              >
                {t("settings.uploadPem")}
              </Button>
              <span className="text-xs text-text-muted">
                {fileName ?? t("settings.noFile")}
              </span>
              {replacing && (
                <Button
                  type="button"
                  variant="secondary"
                  className="ml-auto"
                  onClick={onCancelReplace}
                >
                  {t("common.cancel")}
                </Button>
              )}
            </div>
          </div>
        </details>
      );
    }
    return (
      <div className="flex flex-col gap-2">
        <Input
          // A known id, so a guide's "Go to the key field" can send focus here.
          id={fieldId}
          className="w-full max-w-xl"
          autoComplete="new-password"
          name={`setting-${item.key}`}
          label={label}
          type="password"
          value={draft ?? ""}
          onChange={(e) => onDraft(e.target.value)}
        />
        {replacing && (
          <Button
            type="button"
            variant="secondary"
            className="self-start"
            onClick={onCancelReplace}
          >
            {t("common.cancel")}
          </Button>
        )}
      </div>
    );
  }

  // A fixed set of values (the descriptor's `choices`), each named in the person's words.
  // Labels are keyed by group as well as value, so two settings can share a value
  // (e.g. "daily") without sharing its label.
  if (item.choices) {
    return (
      <Select
        className="w-full max-w-xs"
        name={`setting-${item.key}`}
        label={label}
        value={draft ?? String(item.value ?? "")}
        onChange={(e) => onDraft(e.target.value)}
        error={error}
        options={item.choices.map((c) => ({
          value: c,
          label: t(`settings.choices.${item.group}.${c}`),
        }))}
      />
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
          description={hint}
        />
        {error && <FieldError>{error}</FieldError>}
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
      // A known id, so a guide can send focus here.
      id={fieldId}
      className="w-full max-w-xl"
      autoComplete="off"
      name={`setting-${item.key}`}
      label={label}
      value={draft ?? String(item.value ?? "")}
      onChange={(e) => onDraft(e.target.value)}
      onBlur={onBlur}
      error={error}
    />
  );
}
