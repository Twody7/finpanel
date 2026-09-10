import { useTranslation } from "react-i18next";

export type ProviderId = "enable_banking" | "alpha_vantage" | "coingecko";

/**
 * Neutral glyphs standing in for the providers' marks. Vendor logos are trademarks and
 * would need each vendor's permission to ship in an open-source repo, so these are generic
 * "bank", "stocks" and "coin" symbols that inherit the current text colour.
 */
const GLYPHS: Record<ProviderId, JSX.Element> = {
  enable_banking: (
    <>
      <path d="M3 10 12 4l9 6" />
      <path d="M5 10v9M9.5 10v9M14.5 10v9M19 10v9" />
      <path d="M3 19h18" />
    </>
  ),
  alpha_vantage: (
    <>
      <path d="M3 20h18" />
      <path d="M4 16l5-6 4 3 7-8" />
      <path d="M16 5h4v4" />
    </>
  ),
  coingecko: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v10M9.5 9.5h3.5a1.75 1.75 0 0 1 0 3.5H10a1.75 1.75 0 0 0 0 3.5h4" />
    </>
  ),
};

export function ProviderIcon({
  provider,
  size = 20,
}: {
  provider: ProviderId;
  size?: number;
}) {
  return (
    <svg
      data-testid={`provider-icon-${provider}`}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-text"
    >
      {GLYPHS[provider]}
    </svg>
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
