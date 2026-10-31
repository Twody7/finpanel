import { useTranslation } from "react-i18next";
import { BookOpen } from "lucide-react";
import { useGuide } from "@/app/guide";
import { Button } from "@/shared/ui/Button";
import type { ShortGuide } from "./types";

/**
 * A card's way into its short guide ("Set up Kraken: step by step"), with the look of Enable
 * Banking's and Google Drive's. Docked, the open guide is right beside the card: the button
 * says so and moves focus there. As a sheet it covers the page, so the button is only seen
 * while the guide is closed.
 */
export function ShortGuideButton({
  guide,
  className = "",
}: {
  guide: ShortGuide;
  className?: string;
}) {
  const { t } = useTranslation();
  const g = useGuide();
  const beside = g.open && g.guideId === guide.id && g.docked;
  return (
    <Button
      variant="secondary"
      className={`self-start ${className}`}
      // Where focus lands when the guide closes and whatever opened it is gone.
      data-guide-entry={guide.id}
      icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
      onClick={() => (beside ? g.focusGuide() : g.openGuide(guide.id))}
    >
      {t(beside ? "settings.shortGuide.openActive" : guide.open)}
    </Button>
  );
}
