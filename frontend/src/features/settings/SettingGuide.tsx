import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, ExternalLink } from "lucide-react";
import { ProviderHeader, type ProviderId } from "./ProviderIcon";

/**
 * The one disclosure look in the integration settings (step-by-step guides, the advanced
 * private key section, manual key entry): a quiet outlined panel whose summary is a full
 * row with a turning chevron, and whose body sits under a rule.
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

/** A numbered setup step: the number in a small primary-subtle disc, the text beside it. */
export function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      {/* The <ol> already announces the position; the disc is for the eye. */}
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-xs font-semibold text-primary-subtle-text"
      >
        {n}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">{children}</div>
    </li>
  );
}

/** An external link out to a provider's site, marked as leaving finpanel. */
export function ExternalGuideLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="link inline-flex w-fit items-center gap-1"
    >
      {children}
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
    </a>
  );
}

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
      <p className="max-w-prose text-text-muted">{t(`${i18nKey}.intro`)}</p>
      <ExternalGuideLink href={t(`${i18nKey}.link.href`)}>
        {t(`${i18nKey}.link.text`)}
      </ExternalGuideLink>
      <details className={`mt-auto ${DISCLOSURE}`}>
        <summary className={DISCLOSURE_SUMMARY}>
          <DisclosureChevron />
          {t("settings.guide.title")}
        </summary>
        <ol role="list" className={`${DISCLOSURE_BODY} flex flex-col gap-3`}>
          {steps.map((step, i) => (
            <Step key={i} n={i + 1}>
              {step}
            </Step>
          ))}
        </ol>
      </details>
    </div>
  );
}
