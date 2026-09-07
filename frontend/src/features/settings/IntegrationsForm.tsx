import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { SettingView, ProbeResult } from "./useSettings";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Badge } from "@/shared/ui/Badge";
import { errorMessage } from "@/shared/api/errorMessage";

type Props = {
  items: SettingView[];
  onSave: (key: string, value: unknown) => unknown;
  onClear: (key: string) => unknown;
  onProbe: (group: string) => Promise<ProbeResult>;
  groups?: string[];
};

function probeResultText(t: TFunction, result: ProbeResult): string {
  if (result.status === "ok") return t("settings.probe.ok");
  if (result.status === "not_implemented")
    return t("settings.probe.not_implemented");
  return t("settings.probe.failed", { detail: result.detail });
}

export function IntegrationsForm({
  items,
  onSave,
  onClear,
  onProbe,
  groups,
}: Props) {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState<Record<string, boolean>>({});
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>(
    {},
  );
  const [probing, setProbing] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});

  const filtered = groups
    ? items.filter((i) => groups.includes(i.group))
    : items;
  const byGroup = new Map<string, SettingView[]>();
  for (const item of filtered) {
    const list = byGroup.get(item.group) ?? [];
    list.push(item);
    byGroup.set(item.group, list);
  }

  const setDraft = (key: string, value: string) =>
    setDrafts((d) => ({ ...d, [key]: value }));

  async function saveGroup(group: string, groupItems: SettingView[]) {
    const dirtyKeys = groupItems
      .map((item) => item.key)
      .filter((key) => Object.prototype.hasOwnProperty.call(drafts, key));
    setSaving((s) => ({ ...s, [group]: true }));
    setSaveErrors((e) => {
      const n = { ...e };
      delete n[group];
      return n;
    });
    try {
      for (const key of dirtyKeys) {
        await onSave(key, drafts[key]);
      }
      setDrafts((d) => {
        const n = { ...d };
        dirtyKeys.forEach((key) => delete n[key]);
        return n;
      });
      setReplacing((r) => {
        const n = { ...r };
        dirtyKeys.forEach((key) => delete n[key]);
        return n;
      });
    } catch (err) {
      setSaveErrors((e) => ({ ...e, [group]: errorMessage(err, t) }));
    } finally {
      setSaving((s) => ({ ...s, [group]: false }));
    }
  }

  async function probeGroup(group: string) {
    setProbing((p) => ({ ...p, [group]: true }));
    try {
      const result = await onProbe(group);
      setProbeResults((r) => ({ ...r, [group]: result }));
    } catch (err) {
      setProbeResults((r) => ({
        ...r,
        [group]: { status: "failed", detail: errorMessage(err, t) },
      }));
    } finally {
      setProbing((p) => ({ ...p, [group]: false }));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {[...byGroup.entries()].map(([group, groupItems]) => (
        <div key={group} className="rounded-lg bg-surface-muted p-4">
          <h3 className="mb-3 text-sm font-semibold">
            {t(`settings.groups.${group}`)}
          </h3>
          <div className="flex flex-col gap-3">
            {groupItems.map((item) => (
              <SettingField
                key={item.key}
                item={item}
                draft={drafts[item.key]}
                replacing={!!replacing[item.key]}
                onDraft={(v) => setDraft(item.key, v)}
                onReplace={() =>
                  setReplacing((r) => ({ ...r, [item.key]: true }))
                }
                onClear={() => onClear(item.key)}
              />
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button
              disabled={!!saving[group]}
              loading={!!saving[group]}
              onClick={() => void saveGroup(group, groupItems)}
            >
              {t("common.save")}
            </Button>
            <Button
              variant="secondary"
              loading={!!probing[group]}
              onClick={() => void probeGroup(group)}
            >
              {t("settings.test")}
            </Button>
            {probeResults[group] && (
              <span className="text-sm text-text-muted">
                {probeResultText(t, probeResults[group]!)}
              </span>
            )}
          </div>
          {saveErrors[group] && (
            <p role="alert" className="mt-2 text-sm text-negative">
              {saveErrors[group]}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

function SettingField({
  item,
  draft,
  replacing,
  onDraft,
  onReplace,
  onClear,
}: {
  item: SettingView;
  draft: string | undefined;
  replacing: boolean;
  onDraft: (v: string) => void;
  onReplace: () => void;
  onClear: () => void;
}) {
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

  return (
    <Input
      label={label}
      value={draft ?? (typeof item.value === "string" ? item.value : "")}
      onChange={(e) => onDraft(e.target.value)}
    />
  );
}
