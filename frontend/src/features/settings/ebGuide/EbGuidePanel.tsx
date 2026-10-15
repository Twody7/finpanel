import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { SidePanel } from "@/shared/ui/SidePanel";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { GuideContentProps } from "@/app/guide";
import { useEbGuideProgress } from "./useEbGuideProgress";

const load = () => import("./EbGuide");
const EbGuide = lazy(() => load().then((m) => ({ default: m.EbGuide })));

/** Fetches the guide's code ahead of the click that opens it (the card calls this). */
export const preloadEbGuide = () => void load();

/**
 * The Enable Banking setup guide's side panel. The panel itself is light and renders at once
 * (so it takes focus and docks without waiting); the guide's steps are their own chunk, kept
 * out of the bundle every page loads, and render into the panel's body and footer when ready.
 */
export function EbGuidePanel({ panel, stepId, setStep }: GuideContentProps) {
  const { t } = useTranslation();
  const { env } = useEbGuideProgress();
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);

  return (
    <SidePanel
      {...panel}
      title={t("settings.ebGuide.title")}
      closeLabel={t("settings.ebGuide.close")}
      subtitle={env ? t(`settings.ebGuide.env.${env}`) : undefined}
      footer={<div ref={setFooterEl} />}
    >
      <Suspense
        fallback={
          <div role="status" className="flex flex-col gap-3">
            <span className="sr-only">{t("settings.ebGuide.loading")}</span>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        }
      >
        <EbGuide stepId={stepId} setStep={setStep} footerEl={footerEl} />
      </Suspense>
    </SidePanel>
  );
}
