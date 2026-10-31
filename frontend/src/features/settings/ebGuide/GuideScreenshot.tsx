import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageOff } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import { SHOTS_BASE, altKey } from "./steps";

/**
 * A cropped screen of the service a guide walks through, with the target outlined (the
 * outline is in the image). Click or Enter enlarges it. Its intrinsic size reserves the space
 * before it loads, so the steps below never jump. A file that fails to load (a broken deploy)
 * shows a quiet placeholder of the same shape: the steps' text and quoted labels still guide.
 *
 * Enable Banking's guide passes only `shot`. Another guide passes where its images are, their
 * alt text and its placeholder's words; `pending` (a screenshot not taken yet) shows a compact
 * placeholder at once, without asking for the file. `caption={false}` leaves out the line
 * under the image, for a guide whose step words already say what the image shows (the alt
 * text stays the enlarge button's name).
 */
export function GuideScreenshot({
  shot,
  base = SHOTS_BASE,
  alt: altText,
  missingText,
  pending = false,
  caption = true,
}: {
  shot: { file: string; width: number; height: number };
  /** Where the guide's images are served from; Enable Banking's by default. */
  base?: string;
  /** The alt text; Enable Banking's own key by default. */
  alt?: string;
  /** The placeholder's words for a screenshot not available; Enable Banking's by default. */
  missingText?: string;
  /** Not captured yet: the compact placeholder, and no request for the file. */
  pending?: boolean;
  /** The alt text again under the image, for the eye; true by default. */
  caption?: boolean;
}) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const alt = altText ?? t(altKey(shot));
  const placeholder = missingText ?? t("settings.ebGuide.shotMissing");
  const src = `${base}${shot.file}`;
  const ratio = { aspectRatio: `${shot.width} / ${shot.height}` };

  return (
    <figure className="flex flex-col gap-1.5">
      {pending ? (
        // Plain text, not an image: there is none yet. On the surface fill, as muted text on
        // the subtle one falls short of AA.
        <p className="flex w-full items-start gap-2 rounded-md border border-dashed border-border-strong bg-surface px-3 py-2.5 text-xs text-text-muted">
          <ImageOff aria-hidden="true" className="mt-px h-4 w-4 shrink-0" />
          {placeholder}
        </p>
      ) : missing ? (
        <div
          role="img"
          aria-label={alt}
          style={ratio}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-strong bg-surface-subtle p-4 text-center text-xs text-text-muted"
        >
          <ImageOff aria-hidden="true" className="h-5 w-5" />
          {placeholder}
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
      {caption && (
        <figcaption aria-hidden="true" className="text-xs text-text-muted">
          {alt}
        </figcaption>
      )}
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
