import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories } from "@/features/categories/useCategories";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { ScrollRegion } from "@/shared/ui/ScrollRegion";
import { Select } from "@/shared/ui/Select";
import { TD, TH, TR } from "@/shared/ui/Table";
import type { ImportPreview } from "../api";
import {
  includedSheets,
  lineIncluded,
  sheetChoice,
  undecided,
  type Choices,
} from "./wizardState";

type Props = {
  preview: ImportPreview;
  choices: Choices;
  onChange: (sheet: string, label: string, value: string) => void;
};

export function MatchStep({ preview, choices, onChange }: Props) {
  const { t } = useTranslation();
  const locale = useLocale();
  const currency = useHousehold().data?.base_currency ?? "EUR";
  const categories = useCategories().data ?? [];
  const options = [
    { value: "", label: t("expenses.import.noCategory") },
    ...categories.map((c) => ({ value: c.id, label: `${c.emoji} ${c.name}` })),
    { value: "skip", label: t("expenses.import.skip") },
  ];
  const open = undecided(preview, choices).length;
  // The rows ticked when this step opened. Not live: choosing Skip here would make the row
  // vanish from under the pointer. Going Back and forward remounts, which reads step 2 again.
  const [shown] = useState(
    () =>
      new Map(
        includedSheets(preview, choices).map((s) => [
          s.name,
          new Set(
            s.lines
              .filter((l) =>
                lineIncluded(sheetChoice(choices, s.name), l.label),
              )
              .map((l) => l.label),
          ),
        ]),
      ),
  );
  const sheets = includedSheets(preview, choices)
    .map((s) => ({
      ...s,
      lines: s.lines.filter((l) => shown.get(s.name)?.has(l.label)),
    }))
    .filter((s) => s.lines.length > 0);
  if (sheets.length === 0)
    return (
      <Alert tone="warning" className="max-w-prose">
        {t("expenses.import.noRowsToMatch")}
      </Alert>
    );
  return (
    <div className="flex flex-col gap-6">
      {open > 0 && (
        <Alert tone="info" className="max-w-prose">
          {t("expenses.import.decideAll")}
        </Alert>
      )}
      <p className="max-w-prose text-sm text-text-muted">
        {t("expenses.import.matchHelp")}
      </p>
      {sheets.map((s) => (
        <section key={s.name} className="flex flex-col gap-2">
          {preview.sheets.length > 1 && (
            <h3 className="text-base font-semibold text-text">{s.name}</h3>
          )}
          <ScrollRegion
            label={
              preview.sheets.length > 1
                ? t("expenses.import.matchRegion", { sheet: s.name })
                : t("expenses.import.matchRegionOne")
            }
            hint={t("expenses.import.tableWider")}
            className="-mx-3"
          >
            <table className="w-full max-w-3xl text-sm">
              <thead>
                <tr>
                  <th scope="col" className={`${TH} text-left`}>
                    {t("expenses.import.colLabel")}
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    {t("expenses.import.colTotal")}
                  </th>
                  <th scope="col" className={`${TH} text-left`}>
                    {t("expenses.import.colCategory")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l) => {
                  const locked = l.formula_cells.length > 0;
                  return (
                    <tr key={l.label} className={TR}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        {l.label}
                      </th>
                      <td
                        className={`${TD} whitespace-nowrap text-right tabular-nums text-text-muted`}
                      >
                        {formatMoney(
                          sum(Object.values(l.values)),
                          currency,
                          locale,
                        )}
                      </td>
                      {/* A 40px select fills the row on its own: less padding than TD's. */}
                      <td className="px-3 py-1.5 align-middle">
                        <Select
                          hideLabel
                          label={t("expenses.import.categoryFor", {
                            label: l.label,
                          })}
                          className="min-w-36 max-w-xs sm:min-w-44"
                          disabled={locked}
                          value={
                            locked
                              ? "skip"
                              : (choices[s.name]?.mapping[l.label] ?? "")
                          }
                          onChange={(e) =>
                            onChange(s.name, l.label, e.target.value)
                          }
                          options={options}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
        </section>
      ))}
    </div>
  );
}
