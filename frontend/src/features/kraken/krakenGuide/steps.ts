import {
  guideShot,
  type GuideShot,
  type GuideStep,
} from "@/shared/guide/types";

/**
 * The Kraken card's "How to create a key" (Admin → Integrations): its steps and their screenshots.
 * Files live under `public/guide/kraken/`, named `kraken-NN-<what>.webp`, with their alt text
 * at `accounts.kraken.guide.alt.<file without .webp>`; the manifest test checks both. Check the
 * steps' menu names against Kraken's site when retaking them: Kraken has moved its API settings
 * before. `docs/guides/kraken.md` says the same at length and shows the same files.
 */
const shot = (
  file: string,
  width: number,
  height: number,
  focus: GuideShot["focus"],
): GuideShot => guideShot(file, width, height, focus, "2026-10");

export const KRAKEN_GUIDE: { anchor: string; steps: GuideStep[] } = {
  anchor: "create-a-read-only-key",
  steps: [
    { shots: [shot("kraken-01-connections-api", 1260, 539, "right")] },
    { shots: [shot("kraken-02-add-api-key", 800, 367, "left")] },
    { shots: [shot("kraken-03-generate-key", 800, 287, "center")] },
    { shots: [] },
  ],
};

export const KRAKEN_SHOTS_BASE = "/guide/kraken/";

export const ALL_KRAKEN_SHOTS: GuideShot[] = KRAKEN_GUIDE.steps.flatMap(
  (s) => s.shots,
);

/** The i18n key of a screenshot's alt text. */
export const krakenAltKey = (s: Pick<GuideShot, "file">) =>
  `accounts.kraken.guide.alt.${s.file.replace(/\.webp$/, "")}`;
