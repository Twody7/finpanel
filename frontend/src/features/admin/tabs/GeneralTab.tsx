import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_PAGES, PAGES, PAGE_ICONS } from "@/app/navigation";
import { Alert } from "@/shared/ui/Alert";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
import { useTrackers } from "@/features/trackers/api";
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
  // The Trackers switch says why it can be on with no entry in the sidebar.
  const noTracker = !useTrackers().data?.length;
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
    // wide its fields are. From `2xl` Household takes three fifths: at 1:1 it was too narrow
    // for its two inner columns, and the Menu and Children cards only filled the extra width
    // with air.
    <CardRow from="2xl" cols="3:2">
      {/* The card decides by its own width: wide enough, the household's fields and the
          people who sign in sit side by side instead of leaving half the card empty. */}
      <section
        aria-labelledby={householdId}
        className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`}
      >
        <SectionHeader
          titleId={householdId}
          title={t("admin.general.household")}
          description={t("admin.general.householdDescription")}
        />
        <div className="grid gap-6 [@container(min-width:56rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {/* Save stays with the fields it saves; each person is saved by their own action. */}
          <HouseholdForm submitLabel={t("common.save")} columns={2} />
          <div className="border-t border-border pt-4 [@container(min-width:56rem)]:border-l [@container(min-width:56rem)]:border-t-0 [@container(min-width:56rem)]:pl-6 [@container(min-width:56rem)]:pt-0">
            <People />
          </div>
        </div>
      </section>
      {/* Menu entries and Children's savings are short: side by side under Household below
          2xl, stacked beside it from 2xl, instead of each running the full width. */}
      <div className="grid min-w-0 gap-6 xl:grid-cols-2 2xl:flex 2xl:flex-col">
        {/* The card decides by its own width: two columns of entries once it is wide enough,
            so the list is half as tall beside Household. */}
        <section
          aria-labelledby={menuId}
          className={`${CARD} ${CARD_PADDING} flex flex-col gap-3 [container-type:inline-size]`}
        >
          <SectionHeader
            titleId={menuId}
            title={t("admin.general.menu")}
            description={t("admin.general.menuDescription")}
          />
          {/* Each switch saves on its own, so there is no Save button in this card. Row by
              row, so the tab order follows the eye across the columns. Top-aligned, so
              Dashboard's second line never pushes its row-mate's label down; py-2.5 centres a
              one-line row (24px) in its 44px all the same. */}
          <ul className="grid gap-x-6 [@container(min-width:28rem)]:grid-cols-2">
            {MENU_PAGES.map((p) => (
              <li key={p.key} className="flex min-h-11 items-start py-2.5">
                {
                  // Home is where "/" lands whatever the menu says, so turning it off would
                  // leave the sidebar contradicting the routes. Shown as permanently on, like
                  // Admin, and says so as its description: every row has the same anatomy.
                  p.key === "home" ? (
                    <Switch
                      label={t(p.labelKey)}
                      icon={PAGE_ICONS[p.key]}
                      description={t("admin.general.alwaysVisible")}
                      checked
                      disabled
                      onChange={() => {}}
                    />
                  ) : (
                    <Switch
                      label={t(p.labelKey)}
                      icon={PAGE_ICONS[p.key]}
                      description={
                        p.key === "trackers" && noTracker
                          ? t("trackers.menuHint")
                          : undefined
                      }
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
