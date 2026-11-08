import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_PAGES, PAGES } from "@/app/navigation";
import { Alert } from "@/shared/ui/Alert";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
import { Switch } from "@/shared/ui/Switch";
import { errorMessage } from "@/shared/api/errorMessage";
import { HouseholdForm } from "@/features/household/HouseholdForm";
import { People } from "@/features/household/People";
import { useSetSetting, useSetting } from "@/features/settings/useSettings";
import { ChildrenSection } from "@/features/children/ChildrenSection";

// Children has its own switch, in the Children's savings card: the one place it is set, and the only
// switch the server may refuse.
const MENU_PAGES = PAGES.filter((p) => p.key !== "children");

export function GeneralTab() {
  const { t } = useTranslation();
  const householdId = useId();
  const menuId = useId();
  const enabledPages = useSetting<string[]>(
    "navigation.enabled_pages",
    DEFAULT_PAGES,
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
    // taller one. The split is at `2xl`: from `xl` Admin's own section nav takes a 200px
    // column, which leaves ~750px at 1280 - not two usable columns.
    <CardRow from="2xl">
      <section
        aria-labelledby={householdId}
        className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
      >
        <SectionHeader
          titleId={householdId}
          title={t("admin.general.household")}
          description={t("admin.general.householdDescription")}
        />
        <HouseholdForm submitLabel={t("common.save")} columns={2} />
        {/* Save stays with the fields it saves; each person is saved by their own action. */}
        <div className="border-t border-border pt-4">
          <People />
        </div>
      </section>
      {/* Menu entries is short: Children's savings fills the space under it from 2xl, as one
          grid item, instead of starting a row under the tall Household form. */}
      <div className="flex min-w-0 flex-col gap-6">
        <section
          aria-labelledby={menuId}
          className={`${CARD} ${CARD_PADDING} flex flex-col gap-3`}
        >
          <SectionHeader
            titleId={menuId}
            title={t("admin.general.menu")}
            description={t("admin.general.menuDescription")}
          />
          {/* Each switch saves on its own, so there is no Save button in this card. */}
          <ul className="flex flex-col divide-y divide-border">
            {MENU_PAGES.map((p) => (
              <li
                key={p.key}
                className="flex min-h-12 items-center justify-between gap-3 py-2"
              >
                {
                  // Home is where "/" lands whatever the menu says, so turning it off would
                  // leave the sidebar contradicting the routes. Shown as permanently on, like
                  // Admin.
                  p.key === "home" ? (
                    <>
                      <Switch
                        label={t(p.labelKey)}
                        checked
                        disabled
                        onChange={() => {}}
                      />
                      <span className="text-xs text-text-muted">
                        {t("admin.general.alwaysVisible")}
                      </span>
                    </>
                  ) : (
                    <Switch
                      label={t(p.labelKey)}
                      checked={enabledPages.includes(p.key)}
                      onChange={(checked) => void toggle(p.key, checked)}
                    />
                  )
                }
              </li>
            ))}
          </ul>
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
        </section>
        <ChildrenSection />
      </div>
    </CardRow>
  );
}
