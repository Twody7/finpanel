import type { Broker } from "../api";
import {
  guideShot,
  type GuideShot,
  type GuideStep,
} from "@/shared/guide/types";

/**
 * The import dialog's "How to export" guide: each broker's steps and the screenshots they
 * carry. The doc (`docs/guides/investments.md`) explains the same export at length and shows
 * the same files; the steps' words are in `investments.import.guide.<broker>.<n>`. Files live
 * under `public/guide/brokers/`, named `<broker>-NN-<what>.webp`.
 */
export type BrokerShot = GuideShot;
export type BrokerStep = GuideStep;

const shot = (
  file: string,
  width: number,
  height: number,
  focus: BrokerShot["focus"],
): BrokerShot => guideShot(file, width, height, focus, "2026-10");

export const BROKER_GUIDE: Record<
  Broker,
  {
    /** The heading of the doc's section for this broker. */
    anchor: string;
    /** Has a lead line before its steps (`<broker>.lead`). */
    lead: boolean;
    steps: BrokerStep[];
  }
> = {
  xtb: {
    anchor: "from-xtb",
    lead: false,
    steps: [
      { shots: [shot("xtb-01-account-history", 1400, 144, "right")] },
      { shots: [shot("xtb-02-history-reports", 725, 822, "top")] },
      { shots: [shot("xtb-03-new-report", 725, 822, "top")] },
      { shots: [] },
    ],
  },
  degiro: {
    anchor: "from-degiro",
    lead: true,
    steps: [
      {
        shots: [
          shot("degiro-01-portfolio-export", 1400, 243, "right"),
          shot("degiro-02-export-dialog", 1252, 672, "center"),
        ],
      },
      { shots: [shot("degiro-03-inbox-transactions", 960, 832, "top")] },
      { shots: [shot("degiro-04-transactions-dates", 1400, 198, "left")] },
    ],
  },
};

export const SHOTS_BASE = "/guide/brokers/";

export const ALL_BROKER_SHOTS: BrokerShot[] = Object.values(
  BROKER_GUIDE,
).flatMap((b) => b.steps.flatMap((s) => s.shots));

/** The i18n key of a screenshot's alt text. */
export const brokerAltKey = (s: Pick<BrokerShot, "file">) =>
  `investments.import.guide.alt.${s.file.replace(/\.webp$/, "")}`;
