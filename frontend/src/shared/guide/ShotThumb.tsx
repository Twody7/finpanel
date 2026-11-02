import {
  useRef,
  useState,
  type HTMLAttributes,
  type SyntheticEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ImageOff } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import type { GuideShot } from "./types";

/** Literal strings, so Tailwind finds each. */
const FOCUS: Record<GuideShot["focus"], string> = {
  left: "object-left",
  right: "object-right",
  top: "object-top",
  center: "object-center",
};

const stop = (e: SyntheticEvent) => e.stopPropagation();
/** React's types leave out a dialog's events on a div, which carries them up all the same. */
const CONTAIN = {
  onCancel: stop,
  onClose: stop,
} as HTMLAttributes<HTMLDivElement>;

/**
 * A step's screenshot as a 80 x 48 thumbnail that keeps the part with the thing to press.
 * Click or Enter opens the whole image in a dialog over the one the guide sits in. A file that
 * fails to load shows a quiet placeholder of the same box: the step's words still guide.
 */
export function ShotThumb({
  shot,
  base,
  altKey,
}: {
  shot: GuideShot;
  /** The folder the guide's files are served from ("/guide/brokers/"). */
  base: string;
  /** The i18n key of a screenshot's alt text. */
  altKey: (shot: GuideShot) => string;
}) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const thumb = useRef<HTMLButtonElement>(null);
  // Focus goes back to the thumbnail once the image's dialog is gone.
  const shrink = () => {
    setEnlarged(false);
    requestAnimationFrame(() => thumb.current?.focus());
  };
  const alt = t(altKey(shot));
  const src = `${base}${shot.file}`;

  if (missing)
    return (
      <div
        role="img"
        aria-label={`${alt}. ${t("investments.import.guide.missing")}`}
        className="flex h-12 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border-strong bg-surface-subtle text-text-muted"
      >
        <ImageOff aria-hidden="true" className="h-4 w-4" />
      </div>
    );
  return (
    <>
      <button
        ref={thumb}
        type="button"
        onClick={() => setEnlarged(true)}
        aria-label={t("investments.import.guide.enlarge", { alt })}
        className="block h-12 w-20 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-border"
      >
        <img
          src={src}
          alt=""
          width={shot.width}
          height={shot.height}
          loading="lazy"
          className={`block h-full w-full object-cover ${FOCUS[shot.focus]}`}
          onError={() => setMissing(true)}
        />
      </button>
      {enlarged && (
        // The dialog around the guide may be guarded and listens for these events through the React tree:
        // Escape on this one must close only this one.
        <div {...CONTAIN}>
          <Dialog open onClose={shrink} title={alt} size="image">
            {/* The dialog's title is the alt text: the image doesn't say it again. */}
            <img
              src={src}
              alt=""
              width={shot.width}
              height={shot.height}
              className="block h-auto w-full rounded-md border border-border"
            />
          </Dialog>
        </div>
      )}
    </>
  );
}
