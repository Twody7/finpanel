import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { DOCS_BASE } from "@/features/settings/ebGuide/steps";
import { StepGuide } from "@/shared/guide/StepGuide";
import type { Broker } from "../api";
import { BROKER_GUIDE, brokerAltKey, SHOTS_BASE } from "./steps";

/**
 * "How to export", under the file inputs: the broker's menus as short numbered steps, each
 * with a thumbnail of its screen, and a link to the full guide. Closed until asked; the
 * content follows the broker and the open state stays across a switch. It sits in the import
 * dialog rather than the guide panel: a modal dialog makes the page inert, and closing it to
 * read would lose the account and files chosen.
 */
export function ImportGuide({ broker }: { broker: Broker }) {
  const { t } = useTranslation();
  const guide = BROKER_GUIDE[broker];
  const prefix = `investments.import.guide.${broker}`;
  return (
    <StepGuide
      toggle={t("investments.import.guide.toggle")}
      full={t("investments.import.guide.full")}
      href={`${DOCS_BASE}investments.md#${guide.anchor}`}
      prefix={prefix}
      steps={guide.steps}
      shotsBase={SHOTS_BASE}
      altKey={brokerAltKey}
      lead={
        <>
          {t("investments.import.guide.languages")}
          {guide.lead && <> · {t(`${prefix}.lead`)}</>}
        </>
      }
      components={{
        file: <code className="font-mono text-xs" />,
        download: (
          <Download
            role="img"
            aria-label={t("investments.import.guide.download")}
            className="inline h-3.5 w-3.5 align-text-bottom"
          />
        ),
      }}
    />
  );
}
