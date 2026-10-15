import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

export type FieldRow = {
  /** Enable Banking's label for the box, verbatim. */
  label: string;
  /** What goes in it, in words. */
  what: string;
  /** The value to copy, when finpanel has one (a CopyValue, or its loading or error state). */
  value?: ReactNode;
};

/**
 * Enable Banking's form, box by box, in its own order: the box's label, what to enter, and the
 * value to copy. Numbered like the outlines in the screenshot.
 */
export function GuideFieldTable({ rows }: { rows: FieldRow[] }) {
  const { t } = useTranslation();
  return (
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <thead>
        <tr className="border-b border-border text-xs text-text-muted">
          <th scope="col" className="w-2/5 py-2 pr-3 font-medium">
            {t("settings.ebGuide.steps.details.colField")}
          </th>
          <th scope="col" className="py-2 font-medium">
            {t("settings.ebGuide.steps.details.colValue")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr
            key={row.label}
            className="border-b border-border align-top last:border-b-0"
          >
            <th scope="row" className="py-3 pr-3 font-medium text-text">
              <span className="tabular-nums text-text-muted">{i + 1}. </span>
              &ldquo;{row.label}&rdquo;
            </th>
            <td className="min-w-0 py-3">
              <div className="flex min-w-0 flex-col gap-2">
                <p className="text-text">{row.what}</p>
                {row.value}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
