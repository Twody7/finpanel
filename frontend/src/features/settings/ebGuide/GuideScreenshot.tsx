import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageOff } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import { SHOTS_BASE, altKey, type Shot } from "./steps";

/**
 * A cropped screen of Enable Banking with the target outlined (the outline is in the image).
 * Click or Enter enlarges it. Its intrinsic size reserves the space before it loads, so the
 * steps below never jump. A file that is missing (not captured yet, or a broken deploy) shows
 * a quiet placeholder of the same shape: the steps' text and quoted labels still guide.
 */
export function GuideScreenshot({ shot }: { shot: Shot }) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const alt = t(altKey(shot));
  const src = `${SHOTS_BASE}${shot.file}`;
  const ratio = { aspectRatio: `${shot.width} / ${shot.height}` };

  return (
    <figure className="flex flex-col gap-1.5">
      {missing ? (
        <div
          role="img"
          aria-label={alt}
          style={ratio}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-strong bg-surface-subtle p-4 text-center text-xs text-text-muted"
        >
          <ImageOff aria-hidden="true" className="h-5 w-5" />
          {t("settings.ebGuide.shotMissing")}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setEnlarged(true)}
          aria-label={t("settings.ebGuide.enlarge", { alt })}
          className="block w-full cursor-zoom-in overflow-hidden rounded-md border border-border"
        >
          <img
            src={src}
            alt={alt}
            width={shot.width}
            height={shot.height}
            loading="lazy"
            style={ratio}
            className="block h-auto w-full"
            onError={() => setMissing(true)}
          />
        </button>
      )}
      {/* For the eye: a screen reader already has the alt text, as the enlarge button's
          name (or the placeholder's), and would otherwise read it twice. */}
      <figcaption aria-hidden="true" className="text-xs text-text-muted">
        {alt}
      </figcaption>
      {/* Mounted only while open, so the panel holds one copy of each image. */}
      {enlarged && (
        <Dialog
          open
          onClose={() => setEnlarged(false)}
          title={alt}
          size="image"
        >
          {/* The dialog's title is the alt text: the image doesn't say it again. */}
          <img
            src={src}
            alt=""
            width={shot.width}
            height={shot.height}
            className="block h-auto w-full rounded-md border border-border"
          />
        </Dialog>
      )}
    </figure>
  );
}
