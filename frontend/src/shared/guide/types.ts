/**
 * A short guide's steps and the screenshots they carry: the broker import's "How to export"
 * (in its dialog) and the side panel's short guides (`ShortGuide`) are built from them.
 */
export type GuideShot = {
  /** Under the guide's folder in `public/guide/`, named `<who>-NN-<what>.webp`. */
  file: string;
  /** Intrinsic size: the real image's (each guide's manifest test reads the file). */
  width: number;
  height: number;
  /** When it was taken (YYYY-MM). */
  capturedOn: string;
  /** Which part of the image its thumbnail keeps: where the thing to press is. */
  focus: "left" | "right" | "top" | "center";
};

export type GuideStep = {
  /** The step's copy is `<prefix>.<n>`, n its position from 1. */
  shots: GuideShot[];
};

export const guideShot = (
  file: string,
  width: number,
  height: number,
  focus: GuideShot["focus"],
  capturedOn: string,
): GuideShot => ({ file: `${file}.webp`, width, height, capturedOn, focus });

/** The short guides, shown whole in the side panel (`ShortGuidePanel`). */
export type ShortGuideId = "kraken" | "alpha-vantage" | "coingecko" | "brave";

/**
 * A short setup guide shown whole in the side panel (`ShortGuidePanel`): Kraken's and the
 * three API keys' on Admin → Integrations. Every string is an i18n key.
 */
export type ShortGuide = {
  id: ShortGuideId;
  /** The panel's title ("Set up Kraken"). */
  title: string;
  /** The card's button that opens it ("Set up Kraken: step by step"). */
  open: string;
  /** Step n's words are `${prefix}.${n}`, n from 1. */
  prefix: string;
  steps: GuideStep[];
  /** Where the shots are served from, and their alt text; needed once a step has a shot. */
  shotsBase?: string;
  altKey?: (shot: GuideShot) => string;
  /** Carried by step 1: the provider's site. */
  link?: { text: string; href: string };
  /** The full guide's address (a docs page), linked under the steps. */
  full?: string;
  /** Where "Go to the key field" lands; null when there is no field to fill on the page. */
  target: () => HTMLElement | null;
};
