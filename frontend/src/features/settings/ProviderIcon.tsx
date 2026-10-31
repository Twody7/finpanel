import { useTranslation } from "react-i18next";
import {
  ALPHA_VANTAGE_PNG,
  BRAVE_PNG,
  COINGECKO_PNG,
  ENABLE_BANKING_MASK_PNG,
  GDRIVE_PNG,
  KRAKEN_PNG,
} from "./providerLogos";

export type ProviderId =
  | "enable_banking"
  | "alpha_vantage"
  | "coingecko"
  | "gdrive"
  | "kraken"
  | "brave";

/** The bitmap marks, by provider (Enable Banking's is a mask, drawn apart). */
const PNG: Record<Exclude<ProviderId, "enable_banking">, string> = {
  alpha_vantage: ALPHA_VANTAGE_PNG,
  coingecko: COINGECKO_PNG,
  gdrive: GDRIVE_PNG,
  kraken: KRAKEN_PNG,
  brave: BRAVE_PNG,
};

/**
 * The providers' own marks (see providerLogos.ts for sources and the trademark note).
 * Enable Banking's is a monochrome mask, so it follows the current text colour; the others
 * are bitmap marks embedded as data URIs.
 */
export function ProviderIcon({
  provider,
  size = 20,
}: {
  provider: ProviderId;
  size?: number;
}) {
  const testId = `provider-icon-${provider}`;
  if (provider === "enable_banking") {
    // Rendered through a CSS mask so the mark takes the current text colour in both themes.
    const mask = `url("${ENABLE_BANKING_MASK_PNG}")`;
    return (
      <span
        data-testid={testId}
        aria-hidden="true"
        className="inline-block shrink-0 bg-current text-text"
        style={{
          width: size,
          height: size,
          WebkitMaskImage: mask,
          maskImage: mask,
          WebkitMaskSize: "contain",
          maskSize: "contain",
          WebkitMaskRepeat: "no-repeat",
          maskRepeat: "no-repeat",
        }}
      />
    );
  }
  const src = PNG[provider];
  return (
    <img
      data-testid={testId}
      alt=""
      aria-hidden="true"
      src={src}
      width={size}
      height={size}
      className="shrink-0 rounded-sm"
    />
  );
}

/** Icon plus provider name, used as the heading of each provider's guidance. */
export function ProviderHeader({ provider }: { provider: ProviderId }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 text-sm font-semibold">
      <ProviderIcon provider={provider} />
      <span>{t(`settings.providers.${provider}`)}</span>
    </div>
  );
}
