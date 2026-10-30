/**
 * A short in-dialog guide's manifest: its steps and the screenshots they carry. The broker
 * import's "How to export" and Kraken's "How to create a key" are both built from one.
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
