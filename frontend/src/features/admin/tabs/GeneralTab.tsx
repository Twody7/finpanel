import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PAGES } from "@/app/navigation";
import { Switch } from "@/shared/ui/Switch";
import { errorMessage } from "@/shared/api/errorMessage";
import { HouseholdForm } from "@/features/household/HouseholdForm";
import { useSetSetting, useSetting } from "@/features/settings/useSettings";

export function GeneralTab() {
  const { t } = useTranslation();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    PAGES.map((p) => p.key),
  );
  const setSetting = useSetSetting();
  const [error, setError] = useState<string | null>(null);

  async function toggle(key: string, checked: boolean) {
    const next = checked
      ? PAGES.map((p) => p.key).filter(
          (k) => enabledPages.includes(k) || k === key,
        )
      : enabledPages.filter((k) => k !== key);
    setError(null);
    try {
      await setSetting.mutateAsync({
        key: "navigation.enabled_pages",
        value: next,
      });
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    // A grid of cards, not a stack: a card declares how many columns it spans, never how
    // wide its fields are. `items-start` stops the shorter card stretching to match the
    // taller one. The split is at `xl`, not `lg` - the sidebar plus padding leaves only
    // ~750px at 1024, which is not two usable columns.
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      <div className="rounded-lg bg-surface-muted p-4">
        <h3 className="mb-3 text-sm font-semibold">
          {t("admin.general.household")}
        </h3>
        <HouseholdForm submitLabel={t("common.save")} columns={2} />
      </div>
      <div className="rounded-lg bg-surface-muted p-4">
        <h3 className="mb-3 text-sm font-semibold">
          {t("admin.general.menu")}
        </h3>
        <div className="flex flex-col gap-2">
          {PAGES.map((p) =>
            // Home is where "/" lands whatever the menu says, so turning it off would leave
            // the sidebar contradicting the routes. Shown as permanently on, like Admin.
            p.key === "home" ? (
              <div key={p.key} className="flex items-center gap-2">
                <Switch
                  label={t(p.labelKey)}
                  checked
                  disabled
                  onChange={() => {}}
                />
                <span className="text-xs text-text-muted">
                  {t("admin.general.alwaysVisible")}
                </span>
              </div>
            ) : (
              <Switch
                key={p.key}
                label={t(p.labelKey)}
                checked={enabledPages.includes(p.key)}
                onChange={(checked) => void toggle(p.key, checked)}
              />
            ),
          )}
        </div>
        {error && (
          <p role="alert" className="mt-2 text-sm text-negative">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
