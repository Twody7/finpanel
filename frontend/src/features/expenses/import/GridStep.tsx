import { useTranslation } from "react-i18next";
import { displayLocale } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { Select } from "@/shared/ui/Select";
import { formatDecimal, formatHeader } from "./figures";
import type { ImportPreview } from "../api";
import {
  duplicateMonths,
  includedSheets,
  monthFor,
  otherYearHeaders,
  sheetChoice,
  type Choices,
} from "./wizardState";

type Props = {
  preview: ImportPreview;
  choices: Choices;
  year: number;
  busy: boolean;
  error: string | null;
  onDecimal: (d: "," | ".") => void;
  onOrientation: (sheet: string, o: "columns" | "rows") => void;
  onMonthOverride: (
    sheet: string,
    header: number,
    month: number | null,
  ) => void;
};

export function GridStep({
  preview,
  choices,
  year,
  busy,
  error,
  onDecimal,
  onOrientation,
  onMonthOverride,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const monthName = (m: number) =>
    new Intl.DateTimeFormat(vocab, { month: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(2000, m - 1, 1)),
    );
  const monthOptions = [
    { value: "", label: "—" },
    ...Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1),
      label: monthName(i + 1),
    })),
  ];

  const duplicates = duplicateMonths(preview, choices, year);
  return (
    <div className="flex flex-col gap-6">
      {error && (
        <div
          role="alert"
          className="max-w-prose rounded bg-negative/10 p-3 text-sm text-negative"
        >
          {error}
        </div>
      )}
      {preview.kind === "csv" && (
        <Select
          label={t("expenses.import.decimal")}
          className="max-w-xs"
          disabled={busy}
          value={preview.decimal_separator}
          onChange={(e) => onDecimal(e.target.value as "," | ".")}
          options={[
            { value: ",", label: t("expenses.import.decimalComma") },
            { value: ".", label: t("expenses.import.decimalDot") },
          ]}
        />
      )}
      {includedSheets(preview, choices).map((s) => {
        const choice = sheetChoice(choices, s.name);
        const formulas = s.lines.flatMap((l) => l.formula_cells);
        const unreadable = s.lines.flatMap((l) => l.unreadable_cells);
        return (
          <section key={s.name} className="flex flex-col gap-3">
            {preview.sheets.length > 1 && (
              <h3 className="text-sm font-semibold">{s.name}</h3>
            )}
            <fieldset className="flex flex-wrap gap-4" disabled={busy}>
              {(["columns", "rows"] as const).map((o) => (
                <label key={o} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={`orientation-${s.name}`}
                    checked={s.orientation === o}
                    onChange={() => onOrientation(s.name, o)}
                  />
                  {t(
                    o === "columns"
                      ? "expenses.import.orientationColumns"
                      : "expenses.import.orientationRows",
                  )}
                </label>
              ))}
            </fieldset>
            {s.warnings.map((w) => (
              <p
                key={w}
                role="alert"
                className="max-w-prose text-sm text-text-muted"
              >
                {w}
              </p>
            ))}
            {otherYearHeaders(s, choice, year).map((h) => (
              <p
                key={`year-${h.index}`}
                role="alert"
                className="max-w-prose text-sm text-text-muted"
              >
                {t("expenses.import.otherYear", {
                  header: h.text,
                  year: h.year,
                  importYear: year,
                })}
              </p>
            ))}
            {duplicates
              .filter((d) => d.sheet === s.name)
              .map((d) => (
                <p
                  key={`dup-${d.month}`}
                  role="alert"
                  className="max-w-prose rounded bg-negative/10 p-3 text-sm text-negative"
                >
                  {t("expenses.import.duplicateMonth", {
                    sheet: s.name,
                    month: monthName(d.month),
                  })}
                </p>
              ))}
            {formulas.length > 0 && (
              <p
                role="alert"
                className="max-w-prose rounded bg-negative/10 p-3 text-sm"
              >
                {t("expenses.import.formulaCells", {
                  cells: formulas.join(", "),
                })}
              </p>
            )}
            {unreadable.length > 0 && (
              <p
                role="alert"
                className="max-w-prose rounded bg-negative/10 p-3 text-sm"
              >
                {t("expenses.import.unreadableCells", {
                  cells: unreadable.join(", "),
                })}
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-text-muted/20 text-text-muted">
                    <th className="px-3 py-2" />
                    {s.headers.map((h) => (
                      <th key={h.index} className="px-3 py-2 font-medium">
                        <div className="flex flex-col gap-1">
                          <span>
                            {formatHeader(
                              h.text,
                              monthFor(s, choice, h.index, year),
                              vocab,
                              h.index in choice.monthOverrides ? null : h.year,
                            )}
                          </span>
                          {(monthFor(s, choice, h.index, year) === null ||
                            h.index in choice.monthOverrides) && (
                            <Select
                              hideLabel
                              label={t("expenses.import.ignoredHeader")}
                              className="max-w-xs"
                              value={String(
                                choice.monthOverrides[h.index] ?? "",
                              )}
                              onChange={(e) =>
                                onMonthOverride(
                                  s.name,
                                  h.index,
                                  e.target.value
                                    ? Number(e.target.value)
                                    : null,
                                )
                              }
                              options={monthOptions}
                            />
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.lines.map((l) => (
                    <tr key={l.label} className="border-b border-text-muted/10">
                      <th scope="row" className="px-3 py-2 font-medium">
                        {l.label}
                      </th>
                      {s.headers.map((h) => (
                        <td key={h.index} className="px-3 py-2 tabular-nums">
                          {formatDecimal(
                            l.values[String(h.index)] ?? "",
                            locale,
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
