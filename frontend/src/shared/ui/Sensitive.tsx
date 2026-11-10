import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useHideAmounts } from "@/shared/privacy";

/**
 * A total or balance that "Hide amounts" blurs. The layout stays put (the blurred text keeps
 * its width) and screen readers hear "hidden" instead of the figure. Single transaction
 * amounts are never wrapped: triage needs them.
 */
/**
 * A figure inside a `Trans` sentence ("Holds <amount>€2,340.00</amount> in investments"), set
 * semibold and blurred by Hide amounts. Trans gives the component it clones the figure as its
 * children: a `Sensitive` nested inside another element would be thrown away with them.
 */
export function SensitiveFigure({ children }: { children?: ReactNode }) {
  return (
    <span className="font-semibold tabular-nums">
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

export function Sensitive({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const [hidden] = useHideAmounts();
  if (!hidden) return <>{children}</>;
  return (
    <span className="relative inline-block">
      <span
        aria-hidden="true"
        // Neutral while hidden: a red or green blur would still tell which way it went.
        className="select-none text-text-muted blur-[0.4em] transition-[filter] duration-fast"
      >
        {children}
      </span>
      <span className="sr-only">{t("common.amountHidden")}</span>
    </span>
  );
}
