import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { ExternalGuideLink } from "@/shared/guide/ExternalGuideLink";
import { ShortGuideButton } from "@/shared/guide/ShortGuideButton";
import type { ShortGuide } from "@/shared/guide/types";
import { ProviderHeader, type ProviderId } from "./ProviderIcon";

/**
 * The one disclosure look in the integration settings (the long guides' troubleshooting, the
 * advanced private key section, manual key entry): a quiet outlined panel whose summary is a
 * full row with a turning chevron, and whose body sits under a rule.
 */
export const DISCLOSURE = "group rounded-md border border-border";
export const DISCLOSURE_SUMMARY =
  "flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-4 text-sm font-medium text-text hover:bg-surface-subtle [&::-webkit-details-marker]:hidden";
export const DISCLOSURE_BODY = "border-t border-border p-4";

export function DisclosureChevron() {
  return (
    <ChevronRight
      aria-hidden="true"
      className="h-4 w-4 shrink-0 text-text-muted transition-transform group-open:rotate-90 rtl:rotate-180 rtl:group-open:rotate-90"
    />
  );
}

type Props = {
  /** i18n key prefix holding `${prefix}.intro` and `.link.text`, `.link.href`. */
  i18nKey: string;
  /** The short guide the card's button opens in the side panel. */
  guide: ShortGuide;
  /** When set, an icon + provider name header is rendered above the intro. */
  provider?: ProviderId;
};

/**
 * Per-integration guidance: a one-paragraph explanation, an external link to the
 * provider's site, and the button that opens its steps in the side panel.
 */
export function SettingGuide({ i18nKey, guide, provider }: Props) {
  const { t } = useTranslation();

  return (
    // h-full so this cell can stretch to match its sibling provider column; the button
    // below carries mt-auto so the two providers' buttons share a row regardless of how
    // many lines the intro prose above wraps to.
    <div className="flex h-full flex-col gap-2 text-sm">
      {provider && <ProviderHeader provider={provider} />}
      <p className="max-w-prose text-text-muted">{t(`${i18nKey}.intro`)}</p>
      <ExternalGuideLink href={t(`${i18nKey}.link.href`)}>
        {t(`${i18nKey}.link.text`)}
      </ExternalGuideLink>
      <ShortGuideButton guide={guide} className="mt-auto" />
    </div>
  );
}
