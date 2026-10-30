import type { GuideShot, GuideStep } from "@/shared/guide/types";

/**
 * The Connect Kraken dialog's "How to create a key": its steps and the screenshots they carry.
 * No screenshot yet: the words guide on their own, and an empty box would be blank space.
 * One goes in as `public/guide/kraken/kraken-NN-<what>.webp`, with an entry on its step here
 * (`guideShot(...)`) and its alt text at `accounts.kraken.guide.alt.<file without .webp>`; the
 * dialog shows it with no other change, and the manifest test checks the file. Check the
 * steps' menu names against Kraken's site when taking them: Kraken has moved its API settings
 * before. `docs/guides/kraken.md` says the same at length.
 */
export const KRAKEN_GUIDE: { anchor: string; steps: GuideStep[] } = {
  anchor: "create-a-read-only-key",
  steps: [{ shots: [] }, { shots: [] }, { shots: [] }, { shots: [] }],
};

export const KRAKEN_SHOTS_BASE = "/guide/kraken/";

export const ALL_KRAKEN_SHOTS: GuideShot[] = KRAKEN_GUIDE.steps.flatMap(
  (s) => s.shots,
);

/** The i18n key of a screenshot's alt text. */
export const krakenAltKey = (s: Pick<GuideShot, "file">) =>
  `accounts.kraken.guide.alt.${s.file.replace(/\.webp$/, "")}`;
