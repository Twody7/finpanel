import { useTranslation } from "react-i18next";

type Props = {
  /** i18n key prefix holding `${prefix}.intro`, `.link.text`, `.link.href` and `.steps` (a string array). */
  i18nKey: string;
};

/**
 * Per-integration guidance: a one-paragraph explanation, an external link to the
 * provider's site, and a collapsed "Set up step by step" list of numbered steps.
 */
export function SettingGuide({ i18nKey }: Props) {
  const { t } = useTranslation();
  const steps = t(`${i18nKey}.steps`, { returnObjects: true }) as string[];

  return (
    <div className="flex flex-col gap-2 rounded border border-text-muted/20 bg-surface p-3 text-sm">
      <p className="text-text-muted">{t(`${i18nKey}.intro`)}</p>
      <a
        href={t(`${i18nKey}.link.href`)}
        target="_blank"
        rel="noreferrer noopener"
        className="text-accent underline"
      >
        {t(`${i18nKey}.link.text`)}
      </a>
      <details>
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
