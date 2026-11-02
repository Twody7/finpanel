import { useTranslation } from "react-i18next";
import { GuideScreenshot } from "@/shared/guide/GuideScreenshot";
import { SHOTS_BASE, altKey, type Shot } from "./steps";

/** One of Enable Banking's screenshots, with its alt text and the guide's placeholder. */
export function EbScreenshot({ shot }: { shot: Shot }) {
  const { t } = useTranslation();
  return (
    <GuideScreenshot
      shot={shot}
      base={SHOTS_BASE}
      alt={t(altKey(shot))}
      missingText={t("settings.ebGuide.shotMissing")}
    />
  );
}
