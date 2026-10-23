import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { ratio, sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Overview } from "./api";
import { formatPct, KIND_SWATCH, KINDS } from "./units";

/** The kinds that have value, in the fixed kind order. */
export const splitShown = (overview: Overview) =>
  KINDS.flatMap((kind) =>
    overview.split.filter((s) => s.kind === kind && sign(s.value) > 0),
  );

/**
 * How the worth splits by kind: a bar for the eye and a legend that says it in words, the
 * bar's accessible version (the bar itself is hidden from screen readers). Shown only with two
 * kinds or more: a 100% bar says nothing the group headings don't. Each kind keeps its own
 * colour whatever its rank; a 2px gap of surface separates neighbours without colour.
 */
export function SplitBar({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const shown = splitShown(overview);
  return (
    <Card
      as="section"
      aria-labelledby={headingId}
      className={`flex flex-col gap-4 ${className}`}
    >
      <SectionHeader titleId={headingId} title={t("investments.split.title")} />
      <div
        aria-hidden="true"
        className="flex h-3 gap-0.5 overflow-hidden rounded-full"
      >
        {shown.map((s) => (
          <span
            key={s.kind}
            className={`h-full basis-0 ${KIND_SWATCH[s.kind]}`}
            // A proportion for geometry only: the figures are the legend's.
            style={{ flexGrow: ratio(s.value, overview.worth) }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {shown.map((s) => (
          <li key={s.kind} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${KIND_SWATCH[s.kind]}`}
            />
            <span className="text-text">
              {t(`investments.kinds.${s.kind}`)}
            </span>
            {s.pct != null && (
              <span className="font-medium tabular-nums">
                {formatPct(s.pct, locale, { decimals: 0 })}
              </span>
            )}
            <span className="tabular-nums text-text-muted">
              <Sensitive>
                {formatMoney(s.value, overview.currency, locale)}
              </Sensitive>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
