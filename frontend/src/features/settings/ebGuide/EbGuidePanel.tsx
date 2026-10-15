import { useTranslation } from "react-i18next";
import { SidePanel } from "@/shared/ui/SidePanel";
import type { GuideContentProps } from "@/app/guide";

/**
 * The Enable Banking setup guide in the side panel. For now only its frame and the card's
 * intro; the steps, progress and footer come next.
 */
export function EbGuidePanel({ panel }: GuideContentProps) {
  const { t } = useTranslation();
  return (
    <SidePanel
      {...panel}
      title={t("settings.ebGuide.title")}
      closeLabel={t("settings.ebGuide.close")}
    >
      <p className="max-w-prose text-sm text-text-muted">
        {t("settings.ebGuide.card.intro")}
      </p>
    </SidePanel>
  );
}
