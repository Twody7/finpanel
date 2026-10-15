import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { EB_URL } from "./ebLabels";

/** A wide screen and a mouse: room for Enable Banking's window beside the docked guide. */
const SIDE_BY_SIDE = "(min-width: 1024px) and (pointer: fine)";
const GAP = 24;
const MIN_WIDTH = 720;

/** The docked panel's width when it can't be measured: `clamp(22rem, 30vw, 36rem)`. */
function fallbackPanelWidth() {
  const rem =
    parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Math.min(Math.max(window.innerWidth * 0.3, 22 * rem), 36 * rem);
}

/**
 * Opens Enable Banking's control panel. On a wide screen it is a window sized to cover the
 * screen's left side and leave the docked guide visible on the right; browsers may ignore the
 * position, and then it is just a new window. On a phone or tablet it is a new tab. Every
 * click opens a new one: `noopener` means the old one can't be reused.
 */
export function OpenEbButton() {
  const { t } = useTranslation();
  const sideBySide = useMediaQuery(SIDE_BY_SIDE);
  const ref = useRef<HTMLButtonElement>(null);

  function open() {
    if (!sideBySide) {
      window.open(EB_URL, "_blank", "noopener,noreferrer");
      return;
    }
    const panel = ref.current?.closest("aside")?.getBoundingClientRect().width;
    const panelWidth = panel || fallbackPanelWidth();
    const width = Math.max(
      MIN_WIDTH,
      Math.round(window.screen.availWidth - panelWidth - GAP),
    );
    window.open(
      EB_URL,
      "_blank",
      `popup,noopener,noreferrer,left=0,top=0,width=${width},height=${window.screen.availHeight}`,
    );
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        ref={ref}
        variant="secondary"
        icon={<ExternalLink aria-hidden="true" className="h-4 w-4" />}
        onClick={open}
      >
        {t("settings.ebGuide.openEb")}
      </Button>
      <p className="text-xs text-text-muted">
        {t(
          sideBySide
            ? "settings.ebGuide.openEbHintWide"
            : "settings.ebGuide.openEbHintNarrow",
        )}
      </p>
    </div>
  );
}
