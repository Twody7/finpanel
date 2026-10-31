import { Trans, useTranslation } from "react-i18next";
import { useGuide, type GuideContentProps } from "@/app/guide";
import { GuideScreenshot } from "@/features/settings/ebGuide/GuideScreenshot";
import { ExternalGuideLink, Step } from "@/features/settings/SettingGuide";
import { Button } from "@/shared/ui/Button";
import { SidePanel } from "@/shared/ui/SidePanel";
import type { ShortGuide } from "./types";

/**
 * A short setup guide in the side panel: all its steps at once, each a line of words with
 * its screenshots under them, full width. They are few and short, and read in one glance
 * while the person works on the provider's site: no paging, no footer, no step to remember
 * (`stepId` is ignored). Step 1 carries the provider's link, the last "Go to the key field",
 * and the full guide's link closes the panel's body when there is one.
 */
export function ShortGuidePanel({
  panel,
  guide,
}: GuideContentProps & { guide: ShortGuide }) {
  const { t } = useTranslation();
  const { closeGuide } = useGuide();
  const components = {
    b: <b className="font-medium" />,
    sep: (
      <span className="mx-1">
        <span aria-hidden="true">›</span>
        <span className="sr-only">{t("settings.shortGuide.then")}</span>
      </span>
    ),
  };
  const last = guide.steps.length - 1;

  function goToField() {
    // No field on the page (a key already saved): back to the button that opened the guide.
    if (!guide.target()) return closeGuide();
    // The sheet covers the field and the docked panel narrows the page: close first (focus
    // goes to the field, not back to the opener), then land once the page has reflowed.
    closeGuide({ returnFocus: false });
    setTimeout(() => {
      const field = guide.target();
      field?.scrollIntoView?.({ block: "center" });
      field?.focus();
    }, 0);
  }

  return (
    <SidePanel
      {...panel}
      title={t(guide.title)}
      closeLabel={t("settings.shortGuide.close")}
    >
      <div className="flex flex-col gap-5 text-sm">
        <ol role="list" className="flex flex-col gap-5">
          {guide.steps.map((step, i) => (
            <Step key={i} n={i + 1}>
              <div className="flex flex-col gap-3">
                <p className="text-text">
                  <Trans
                    i18nKey={`${guide.prefix}.${i + 1}`}
                    components={components}
                  />
                </p>
                {i === 0 && guide.link && (
                  <ExternalGuideLink href={t(guide.link.href)}>
                    {t(guide.link.text)}
                  </ExternalGuideLink>
                )}
                {step.shots.map((shot) => (
                  <GuideScreenshot
                    key={shot.file}
                    shot={shot}
                    base={guide.shotsBase}
                    alt={guide.altKey ? t(guide.altKey(shot)) : undefined}
                    missingText={t("settings.shortGuide.shotMissing")}
                    caption={false}
                  />
                ))}
                {i === last && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="self-start"
                    onClick={goToField}
                  >
                    {t("settings.shortGuide.goToField")}
                  </Button>
                )}
              </div>
            </Step>
          ))}
        </ol>
        {guide.full && (
          <div className="border-t border-border pt-4">
            <ExternalGuideLink href={guide.full}>
              {t("settings.shortGuide.full")}
            </ExternalGuideLink>
          </div>
        )}
      </div>
    </SidePanel>
  );
}
