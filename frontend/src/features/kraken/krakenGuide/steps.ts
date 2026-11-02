import { DOCS_BASE } from "@/features/settings/ebGuide/steps";
import {
  guideShot,
  type GuideShot,
  type GuideStep,
  type ShortGuide,
} from "@/shared/guide/types";

/** The Kraken card's heading on Admin → Integrations: the target of `#kraken` links. */
export const KRAKEN_CARD_ID = "kraken";
/** The card's "Add another key" button. */
export const KRAKEN_ADD_ANOTHER_ID = "kraken-add-another";
/** `data-guide-target` on the open form's API key field: where "Go to the key field" lands. */
export const KRAKEN_KEY_TARGET = "kraken";

/**
 * The Kraken card's setup guide, which opens in the side panel ("Set up Kraken: step by
 * step", Admin → Integrations): its steps and their screenshots.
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

/**
 * The open form's API key field (the first key's form, Add another key's, or a line's
 * Replace key), else Add another key, else the card's heading.
 */
function krakenTarget(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      `[data-guide-target="${KRAKEN_KEY_TARGET}"]`,
    ) ??
    document.getElementById(KRAKEN_ADD_ANOTHER_ID) ??
    document.getElementById(KRAKEN_CARD_ID)
  );
}

export const KRAKEN_SHORT_GUIDE: ShortGuide = {
  id: "kraken",
  title: "accounts.kraken.guide.title",
  open: "accounts.kraken.guide.open",
  prefix: "accounts.kraken.guide",
  steps: KRAKEN_GUIDE.steps,
  shotsBase: KRAKEN_SHOTS_BASE,
  altKey: krakenAltKey,
  link: {
    text: "accounts.kraken.guide.link.text",
    href: "accounts.kraken.guide.link.href",
  },
  full: `${DOCS_BASE}kraken.md#${KRAKEN_GUIDE.anchor}`,
  target: krakenTarget,
};
