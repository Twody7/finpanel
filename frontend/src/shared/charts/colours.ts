/**
 * The chart colours' companions, shared by every donut: each chart fill's legend swatch, the
 * ink of a % drawn on it, and its icon badge's tint. Literal strings, so Tailwind finds every
 * class.
 */

/**
 * The badge's tint, per chart slot, and Other's: a 20% tint with the body text on it is at
 * least 11:1 in both themes; a solid chart fill under white or navy text is not (UX review
 * §2).
 */
export const TONES: Record<number | "other", { fill: string }> = {
  1: { fill: "bg-chart-1/20" },
  2: { fill: "bg-chart-2/20" },
  3: { fill: "bg-chart-3/20" },
  4: { fill: "bg-chart-4/20" },
  5: { fill: "bg-chart-5/20" },
  6: { fill: "bg-chart-6/20" },
  other: { fill: "bg-chart-other/20" },
};

/** A chart fill's badge tint. */
export const CHART_TINT: Record<string, string> = {
  "fill-chart-1": TONES[1]!.fill,
  "fill-chart-2": TONES[2]!.fill,
  "fill-chart-3": TONES[3]!.fill,
  "fill-chart-4": TONES[4]!.fill,
  "fill-chart-5": TONES[5]!.fill,
  "fill-chart-6": TONES[6]!.fill,
  "fill-chart-other": TONES.other!.fill,
};

/** A chart fill's legend swatch. */
export const CHART_SWATCH: Record<string, string> = {
  "fill-chart-1": "bg-chart-1",
  "fill-chart-2": "bg-chart-2",
  "fill-chart-3": "bg-chart-3",
  "fill-chart-4": "bg-chart-4",
  "fill-chart-5": "bg-chart-5",
  "fill-chart-6": "bg-chart-6",
  "fill-chart-other": "bg-chart-other",
};

/**
 * The ink of a % label drawn on each chart colour (UX review feedback-2 §3.3): the chart
 * colours are the same in both themes, so the ink is fixed per colour. The surface colour on
 * blue and indigo (the near-white text colour in dark), the brand navy (navy in both themes)
 * on the light fills. Indigo stays under 4.5:1 with any token; its label is a copy of the
 * legend's %, which keeps full contrast.
 */
export const CHART_INK: Record<string, string> = {
  "fill-chart-1": "fill-surface dark:fill-text",
  "fill-chart-5": "fill-surface dark:fill-text",
  "fill-chart-2": "fill-brand-navy",
  "fill-chart-3": "fill-brand-navy",
  "fill-chart-4": "fill-brand-navy",
  "fill-chart-6": "fill-brand-navy",
  "fill-chart-other": "fill-brand-navy",
};
