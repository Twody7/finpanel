import { useTranslation } from "react-i18next";
import { useCategories } from "@/features/categories/useCategories";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Select } from "@/shared/ui/Select";
import type { ImportPreview } from "../api";
import { includedSheets, undecided, type Choices } from "./wizardState";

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
  return (
    <div className="flex flex-col gap-6">
      {open > 0 && (
        <p className="text-sm text-text-muted">
          {t("expenses.import.decideAll")}
        </p>
      )}
      {includedSheets(preview, choices).map((s) => (
        <section key={s.name} className="flex flex-col gap-2">
          {preview.sheets.length > 1 && (
            <h3 className="text-sm font-semibold">{s.name}</h3>
          )}
          <table className="w-full max-w-3xl text-left text-sm">
            <thead className="sr-only">
              <tr>
                <th>{t("expenses.import.colLabel")}</th>
                <th>{t("expenses.import.colTotal")}</th>
                <th>{t("expenses.import.colCategory")}</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l) => {
                const locked = l.formula_cells.length > 0;
                return (
                  <tr key={l.label} className="border-b border-text-muted/10">
                    <th scope="row" className="py-2 pr-4 font-medium">
                      {l.label}
                    </th>
                    <td className="px-4 py-2 text-right tabular-nums text-text-muted">
                      {formatMoney(
                        sum(Object.values(l.values)),
                        currency,
                        locale,
                      )}
                    </td>
                    <td className="py-2 pl-4">
                      <Select
                        hideLabel
                        label={t("expenses.import.categoryFor", {
                          label: l.label,
                        })}
                        className="max-w-xs"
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
        </section>
      ))}
    </div>
  );
}
