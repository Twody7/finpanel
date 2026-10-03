import { useTranslation } from "react-i18next";
import { displayLocale } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { Alert } from "@/shared/ui/Alert";
import { Select } from "@/shared/ui/Select";
import { TD, TH, TR } from "@/shared/ui/Table";
import { formatDecimal, formatHeader } from "./figures";
import { OPTION_ROW } from "./UploadStep";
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
        <Alert tone="danger" role="alert" className="max-w-prose">
          {error}
        </Alert>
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
      <div className="flex flex-col divide-y divide-border">
        {includedSheets(preview, choices).map((s) => {
          const choice = sheetChoice(choices, s.name);
          const formulas = s.lines.flatMap((l) => l.formula_cells);
          const unreadable = s.lines.flatMap((l) => l.unreadable_cells);
          return (
            <section
              key={s.name}
              className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0"
            >
              {preview.sheets.length > 1 && (
                <h3 className="text-base font-semibold text-text">{s.name}</h3>
              )}
              <fieldset disabled={busy}>
                <legend className="mb-1 text-sm font-medium text-text">
                  {t("expenses.import.orientation")}
                </legend>
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-6">
                  {(["columns", "rows"] as const).map((o) => (
                    <label key={o} className={OPTION_ROW}>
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
                </div>
              </fieldset>
              {/* Errors block the step (danger); notes about rows left out do not (warning). */}
              {s.warnings.map((w) => (
                <Alert
                  key={w}
                  tone="warning"
                  role="alert"
                  className="max-w-prose"
                >
                  {w}
                </Alert>
              ))}
              {otherYearHeaders(s, choice, year).map((h) => (
                <Alert
                  key={`year-${h.index}`}
                  tone="warning"
                  role="alert"
                  className="max-w-prose"
                >
                  {t("expenses.import.otherYear", {
                    header: h.text,
                    year: h.year,
                    importYear: year,
                  })}
                </Alert>
              ))}
              {duplicates
                .filter((d) => d.sheet === s.name)
                .map((d) => (
                  <Alert
                    key={`dup-${d.month}`}
                    tone="danger"
                    role="alert"
                    className="max-w-prose"
                  >
                    {t("expenses.import.duplicateMonth", {
                      sheet: s.name,
                      month: monthName(d.month),
                    })}
                  </Alert>
                ))}
              {formulas.length > 0 && (
                <Alert tone="warning" role="alert" className="max-w-prose">
                  {t("expenses.import.formulaCells", {
                    cells: formulas.join(", "),
                  })}
                </Alert>
              )}
              {unreadable.length > 0 && (
                <Alert tone="warning" role="alert" className="max-w-prose">
                  {t("expenses.import.unreadableCells", {
                    cells: unreadable.join(", "),
                  })}
                </Alert>
              )}
              {/* The sheet as read: a quiet inner panel, scrolling sideways on its own. */}
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className={`${TH} sticky left-0 bg-surface`} />
                      {s.headers.map((h) => (
                        <th
                          key={h.index}
                          className={`${TH} py-2 text-right align-bottom`}
                        >
                          <div className="flex flex-col items-end gap-1">
                            <span>
                              {formatHeader(
                                h.text,
                                monthFor(s, choice, h.index, year),
                                vocab,
                                h.index in choice.monthOverrides
                                  ? null
                                  : h.year,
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
                      <tr key={l.label} className={TR}>
                        <th
                          scope="row"
                          className={`${TD} sticky left-0 whitespace-nowrap bg-surface text-left font-medium`}
                        >
                          {l.label}
                        </th>
                        {s.headers.map((h) => (
                          <td
                            key={h.index}
                            className={`${TD} whitespace-nowrap text-right tabular-nums`}
                          >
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
    </div>
  );
}
