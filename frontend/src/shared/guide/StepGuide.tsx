import { useId, useState, type ReactElement, type ReactNode } from "react";
import { Trans } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { ExternalGuideLink } from "./ExternalGuideLink";
import { Button } from "@/shared/ui/Button";
import { ShotThumb } from "./ShotThumb";
import { useGuideComponents } from "./useGuideComponents";
import type { GuideShot, GuideStep } from "./types";

/**
 * A toggle that opens short numbered steps, each with the thumbnails of its screens, and a
 * link to the full guide. It sits inside the dialog it helps with: a modal dialog makes the
 * page inert, and closing it to read would lose what was typed. The steps' words are
 * `<prefix>.<n>`; `components` are the tags they may use beyond `b` and `sep` (a "›" between
 * menu names, read as "then"). The broker import's "How to export" is one; a guide outside a
 * dialog opens in the side panel instead (`ShortGuidePanel`).
 */
export function StepGuide({
  toggle,
  full,
  href,
  prefix,
  steps,
  shotsBase,
  altKey,
  lead,
  components: extra,
}: {
  /** The toggle's label ("How to export"). */
  toggle: string;
  /** The full guide link's label. */
  full: string;
  href: string;
  prefix: string;
  steps: GuideStep[];
  shotsBase: string;
  altKey: (shot: GuideShot) => string;
  /** A muted line before the steps. */
  lead?: ReactNode;
  components?: Record<string, ReactElement>;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const components = useGuideComponents(extra);

  return (
    <div className="flex flex-col gap-3">
      <Button
        variant="secondary"
        size="sm"
        className="self-start"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          className={`h-4 w-4 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
        />
        {toggle}
      </Button>
      {open && (
        <div id={panelId} className="flex flex-col gap-3">
          {lead && <p className="text-xs text-text-muted">{lead}</p>}
          <ol role="list" className="flex flex-col gap-3">
            {steps.map((step, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-text">
                <span
                  aria-hidden="true"
                  className="w-4 shrink-0 pt-px text-text-muted tabular-nums"
                >
                  {i + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0 flex-1 basis-40">
                    <Trans
                      i18nKey={`${prefix}.${i + 1}`}
                      components={components}
                    />
                  </span>
                  {step.shots.length > 0 && (
                    <span className="flex shrink-0 gap-1.5">
                      {step.shots.map((shot) => (
                        <ShotThumb
                          key={shot.file}
                          shot={shot}
                          base={shotsBase}
                          altKey={altKey}
                        />
                      ))}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <ExternalGuideLink href={href}>{full}</ExternalGuideLink>
        </div>
      )}
    </div>
  );
}
