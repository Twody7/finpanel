import { KRAKEN_SHORT_GUIDE } from "@/features/kraken/krakenGuide/steps";
import { KEY_GUIDES } from "@/features/settings/shortGuides";
import type { ShortGuide, ShortGuideId } from "@/shared/guide/types";

/** The guides shown whole in the side panel (`ShortGuidePanel`), by their id. */
export const SHORT_GUIDES: Record<ShortGuideId, ShortGuide> = {
  kraken: KRAKEN_SHORT_GUIDE,
  ...KEY_GUIDES,
};
