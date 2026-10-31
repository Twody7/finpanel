import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";

/**
 * The tags a short guide's step words may use with `Trans`: `b` for a label on the provider's
 * screen, `sep` for a "›" between menu names (read as "then"), and any `extra` of its own.
 */
export function useGuideComponents(
  extra: Record<string, ReactElement> = {},
): Record<string, ReactElement> {
  const { t } = useTranslation();
  return {
    b: <b className="font-medium text-text" />,
    sep: (
      <span className="mx-1">
        <span aria-hidden="true">›</span>
        <span className="sr-only">{t("guide.then")}</span>
      </span>
    ),
    ...extra,
  };
}
