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
          <ul className="flex flex-col gap-2">
            {s.lines.map((l) => {
              const locked = l.formula_cells.length > 0;
              return (
                <li key={l.label} className="flex flex-wrap items-center gap-3">
                  <span className="min-w-40 flex-1 text-sm font-medium">
                    {l.label}
                  </span>
                  <span className="w-28 text-right text-sm tabular-nums text-text-muted">
                    {formatMoney(
                      sum(Object.values(l.values)),
                      currency,
                      locale,
                    )}
                  </span>
                  <Select
                    hideLabel
                    label={t("expenses.import.categoryFor", { label: l.label })}
                    className="max-w-xs"
                    disabled={locked}
                    value={
                      locked
                        ? "skip"
                        : (choices[s.name]?.mapping[l.label] ?? "")
                    }
                    onChange={(e) => onChange(s.name, l.label, e.target.value)}
                    options={options}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
