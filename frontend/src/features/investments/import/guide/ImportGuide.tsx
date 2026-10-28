import { useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ChevronRight, Download } from "lucide-react";
import { ExternalGuideLink } from "@/features/settings/SettingGuide";
import { DOCS_BASE } from "@/features/settings/ebGuide/steps";
import { Button } from "@/shared/ui/Button";
import type { Broker } from "../api";
import { ShotThumb } from "./ShotThumb";
import { BROKER_GUIDE } from "./steps";

/**
 * "How to export", under the file inputs: the broker's menus as short numbered steps, each
 * with a thumbnail of its screen, and a link to the full guide. Closed until asked; the
 * content follows the broker and the open state stays across a switch. It sits in the import
 * dialog rather than the guide panel: a modal dialog makes the page inert, and closing it to
 * read would lose the account and files chosen.
 */
export function ImportGuide({ broker }: { broker: Broker }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const guide = BROKER_GUIDE[broker];
  const prefix = `investments.import.guide.${broker}`;
  const components = {
    b: <b className="font-medium text-text" />,
    file: <code className="font-mono text-xs" />,
    sep: (
      <span className="mx-1">
        <span aria-hidden="true">›</span>
        <span className="sr-only">{t("investments.import.guide.then")}</span>
      </span>
    ),
    download: (
      <Download
        role="img"
        aria-label={t("investments.import.guide.download")}
        className="inline h-3.5 w-3.5 align-text-bottom"
      />
    ),
  };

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
        {t("investments.import.guide.toggle")}
      </Button>
      {open && (
        <div id={panelId} className="flex flex-col gap-3">
          <p className="text-xs text-text-muted">
            {t("investments.import.guide.languages")}
            {guide.lead && <> · {t(`${prefix}.lead`)}</>}
          </p>
          <ol role="list" className="flex flex-col gap-3">
            {guide.steps.map((step, i) => (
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
                        <ShotThumb key={shot.file} shot={shot} />
                      ))}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <ExternalGuideLink
            href={`${DOCS_BASE}investments.md#${guide.anchor}`}
          >
            {t("investments.import.guide.full")}
          </ExternalGuideLink>
        </div>
      )}
    </div>
  );
}
