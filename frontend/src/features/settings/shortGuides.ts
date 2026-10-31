import type { ShortGuideId } from "@/app/guide";
import { KRAKEN_SHORT_GUIDE } from "@/features/kraken/krakenGuide/steps";
import type { ShortGuide } from "@/shared/guide/types";

/** A setting's field (SettingField's id), where "Go to the key field" lands. */
const settingField = (key: string) => () =>
  document.getElementById(`setting-${key}`);

/**
 * A key the Integrations tab asks for, set up in three steps on the provider's site. Their
 * words are `<prefix>.1`…`.3`, beside the card's own intro and link (`<prefix>.intro`,
 * `.link`). No screenshots yet: one added later is a `shots` entry under its step, its file
 * under `public/guide/<id>/` and its alt text under `<prefix>.alt`.
 */
function keyGuide(
  id: ShortGuideId,
  prefix: string,
  settingKey: string,
): ShortGuide {
  return {
    id,
    title: `${prefix}.title`,
    open: `${prefix}.open`,
    prefix,
    steps: [{ shots: [] }, { shots: [] }, { shots: [] }],
    link: { text: `${prefix}.link.text`, href: `${prefix}.link.href` },
    target: settingField(settingKey),
  };
}

/** The guides shown whole in the side panel (`ShortGuidePanel`), by their id. */
export const SHORT_GUIDES: Record<ShortGuideId, ShortGuide> = {
  kraken: KRAKEN_SHORT_GUIDE,
  "alpha-vantage": keyGuide(
    "alpha-vantage",
    "settings.guide.pricing.alpha_vantage",
    "pricing.alpha_vantage.api_key",
  ),
  coingecko: keyGuide(
    "coingecko",
    "settings.guide.pricing.coingecko",
    "pricing.coingecko.api_key",
  ),
  brave: keyGuide(
    "brave",
    "settings.guide.search.brave",
    "search.brave_api_key",
  ),
};
