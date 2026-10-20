import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { SidePanel } from "@/shared/ui/SidePanel";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { GuideContentProps } from "@/app/guide";

const load = () => import("./GdriveGuide");
const GdriveGuide = lazy(() =>
  load().then((m) => ({ default: m.GdriveGuide })),
);

/** Fetches the guide's code ahead of the click that opens it (the card calls this). */
export const preloadGdriveGuide = () => void load();

/**
 * The Google Drive setup guide's side panel. The panel itself is light and renders at once
 * (so it takes focus and docks without waiting); the guide's steps are their own chunk and
 * render into the panel's body and footer when ready.
 */
export function GdriveGuidePanel({
  panel,
  stepId,
  setStep,
}: GuideContentProps) {
  const { t } = useTranslation();
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);
  return (
    <SidePanel
      {...panel}
      title={t("gdrive.guide.title")}
      closeLabel={t("gdrive.guide.close")}
      footer={<div ref={setFooterEl} />}
    >
      <Suspense
        fallback={
          <div role="status" className="flex flex-col gap-3">
            <span className="sr-only">{t("gdrive.guide.loading")}</span>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        }
      >
        <GdriveGuide stepId={stepId} setStep={setStep} footerEl={footerEl} />
      </Suspense>
    </SidePanel>
  );
}
