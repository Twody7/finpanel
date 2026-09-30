import { useTranslation } from "react-i18next";
import { ProviderHeader, type ProviderId } from "./ProviderIcon";

type Props = {
  /** i18n key prefix holding `${prefix}.intro`, `.link.text`, `.link.href` and `.steps` (a string array). */
  i18nKey: string;
  /** When set, an icon + provider name header is rendered above the intro. */
  provider?: ProviderId;
};

/**
 * Per-integration guidance: a one-paragraph explanation, an external link to the
 * provider's site, and a collapsed "Set up step by step" list of numbered steps.
 */
export function SettingGuide({ i18nKey, provider }: Props) {
  const { t } = useTranslation();
  const steps = t(`${i18nKey}.steps`, { returnObjects: true }) as string[];

  return (
    // h-full so this cell can stretch to match its sibling provider column; the <details>
    // below carries mt-auto so the two providers' step lists bottom-align regardless of how
    // many lines the intro prose above wraps to.
    <div className="flex h-full flex-col gap-2 text-sm">
      {provider && <ProviderHeader provider={provider} />}
      <p className="text-text-muted">{t(`${i18nKey}.intro`)}</p>
      <a
        href={t(`${i18nKey}.link.href`)}
        target="_blank"
        rel="noreferrer noopener"
        className="text-accent underline"
      >
        {t(`${i18nKey}.link.text`)}
      </a>
      <details className="mt-auto rounded border border-text-muted/20 bg-surface p-3">
        <summary className="cursor-pointer font-medium">
          {t("settings.guide.title")}
        </summary>
        <ol className="mt-2 list-decimal gap-1 pl-5">
          {steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </details>
    </div>
  );
}
