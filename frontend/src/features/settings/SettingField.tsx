import { useTranslation } from "react-i18next";
import type { SettingView } from "./useSettings";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Badge } from "@/shared/ui/Badge";
import { Switch } from "@/shared/ui/Switch";

type Props = {
  item: SettingView;
  draft: string | undefined;
  replacing: boolean;
  error?: string;
  onDraft: (v: string) => void;
  onReplace: () => void;
  onClear: () => void;
};

export function SettingField({
  item,
  draft,
  replacing,
  error,
  onDraft,
  onReplace,
  onClear,
}: Props) {
  const { t } = useTranslation();
  const label = t(item.label_key);
  const fieldId = `setting-${item.key}`;

  if (item.is_secret) {
    if (item.is_set && !replacing) {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">{label}</span>
          <Badge tone="positive">{t("settings.configured")}</Badge>
          <span className="text-xs text-text-muted">{`•••• ${item.hint ?? ""}`}</span>
          <Button variant="ghost" onClick={onReplace}>
            {t("settings.replace")}
          </Button>
          <Button variant="ghost" onClick={onClear}>
            {t("settings.clear")}
          </Button>
        </div>
      );
    }
    if (item.type === "pem") {
      return (
        <div className="flex flex-col gap-1">
          <label htmlFor={fieldId} className="text-sm font-medium">
            {label}
          </label>
          <textarea
            id={fieldId}
            value={draft ?? ""}
            onChange={(e) => onDraft(e.target.value)}
            className="min-h-24 rounded border border-text-muted/30 bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
          />
          <input
            type="file"
            accept=".pem,.key"
            aria-label={t("settings.uploadFile")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => onDraft(String(reader.result ?? ""));
              reader.readAsText(file);
            }}
          />
        </div>
      );
    }
    return (
      <Input
        label={label}
        type="password"
        value={draft ?? ""}
        onChange={(e) => onDraft(e.target.value)}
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
      label={label}
      value={draft ?? String(item.value ?? "")}
      onChange={(e) => onDraft(e.target.value)}
      error={error}
    />
  );
}
