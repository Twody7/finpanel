import { useEffect, useRef } from "react";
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
  lineChoice,
  lineIncluded,
  monthFor,
  otherYearHeaders,
  sheetChoice,
  unsetColumns,
  visibleHeaders,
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
  /** Rows to import or skip, by label: the same choice the Match step makes. */
  onLines: (sheet: string, changes: Record<string, string>) => void;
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
  onLines,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const monthName = (m: number) =>
    new Intl.DateTimeFormat(vocab, { month: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(2000, m - 1, 1)),
    );
  // Three letters, capitalised and without Intl's trailing dot ("fev." → "Fev").
  const shortMonth = (m: number) => {
    const s = new Intl.DateTimeFormat(vocab, {
      month: "short",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(2000, m - 1, 1)))
      .replace(/\.$/, "");
    return s.charAt(0).toLocaleUpperCase(vocab) + s.slice(1);
  };
  const months = Array.from({ length: 12 }, (_, i) => ({
    value: String(i + 1),
    label: shortMonth(i + 1),
  }));
  const skip = { value: "skip", label: t("expenses.import.skipColumn") };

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
          const headers = visibleHeaders(s);
          const unset = unsetColumns(s, choice);
          const included = s.lines.filter((l) => lineIncluded(choice, l.label));
          const importedMonths = new Set(
            headers
              .map((h) => monthFor(s, choice, h.index, year))
              .filter((m) => m !== null),
          ).size;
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
              {unset.length > 0 && (
                <Alert tone="warning" role="alert" className="max-w-prose">
                  {t("expenses.import.chooseMonths", { count: unset.length })}
                </Alert>
              )}
              <p className="max-w-prose text-sm text-text-muted">
                {t("expenses.import.gridHelp")}
              </p>
              {/* The sheet as read: a quiet inner panel, scrolling sideways on its own. */}
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th
                        className={`${TH} sticky left-0 z-10 bg-surface text-left`}
                      >
                        <label className="inline-flex min-h-6 items-center gap-2">
                          <AllRows
                            included={included.length}
                            total={s.lines.length}
                            onChange={(on) =>
                              onLines(
                                s.name,
                                Object.fromEntries(
                                  s.lines.map((l) => [
                                    l.label,
                                    lineChoice(l, on),
                                  ]),
                                ),
                              )
                            }
                            label={t("expenses.import.allRows")}
                          />
                        </label>
                      </th>
                      {headers.map((h) => {
                        const month = monthFor(s, choice, h.index, year);
                        const overridden = h.index in choice.monthOverrides;
                        const isUnset = unset.includes(h);
                        const value = isUnset
                          ? ""
                          : month === null
                            ? "skip"
                            : String(month);
                        const headerId = `hdr-${s.name}-${h.index}`;
                        return (
                          <th
                            key={h.index}
                            className={`${TH} py-2 text-right align-bottom`}
                          >
                            <div className="flex flex-col items-end gap-1">
                              {/* The sheet's own heading ("Janeiro"), so the match beside it
                                  can be checked; a dated one is spelled out readably. */}
                              <span id={headerId}>
                                {h.year != null && !overridden
                                  ? formatHeader(h.text, month, vocab, h.year)
                                  : h.text}
                              </span>
                              <Select
                                hideLabel
                                label={t("expenses.import.monthFor", {
                                  column: h.index + 1,
                                })}
                                aria-describedby={headerId}
                                className={`min-w-24 ${isUnset ? "[&_select]:border-warning" : ""}`}
                                value={value}
                                onChange={(e) =>
                                  onMonthOverride(
                                    s.name,
                                    h.index,
                                    e.target.value === "skip"
                                      ? null
                                      : Number(e.target.value),
                                  )
                                }
                                options={[
                                  ...(isUnset
                                    ? [
                                        {
                                          value: "",
                                          label: t(
                                            "expenses.import.chooseMonth",
                                          ),
                                        },
                                      ]
                                    : []),
                                  skip,
                                  ...months,
                                ]}
                              />
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {s.lines.map((l, n) => {
                      const on = lineIncluded(choice, l.label);
                      return (
                        <tr key={l.label} className={TR}>
                          <th
                            scope="row"
                            className={`${TD} sticky left-0 z-10 whitespace-nowrap bg-surface text-left font-medium ${on ? "text-text" : "text-text-muted"}`}
                          >
                            <label className="inline-flex min-h-6 cursor-pointer items-center gap-2">
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={(e) =>
                                  onLines(s.name, {
                                    [l.label]: lineChoice(l, e.target.checked),
                                  })
                                }
                                aria-label={t("expenses.import.importRow", {
                                  row: l.label || n + 1,
                                })}
                              />
                              {l.label}
                            </label>
                          </th>
                          {headers.map((h) => {
                            const counted =
                              on && monthFor(s, choice, h.index, year) !== null;
                            return (
                              <td
                                key={h.index}
                                className={`${TD} whitespace-nowrap text-right tabular-nums ${counted ? "text-text" : "text-text-muted"}`}
                              >
                                {formatDecimal(
                                  l.values[String(h.index)] ?? "",
                                  locale,
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {/* What will land, said once: the guard against counting a total twice. */}
              <p role="status" className="text-sm text-text-muted">
                {t("expenses.import.willImport", {
                  rows: included.length,
                  total: s.lines.length,
                  months: importedMonths,
                })}
              </p>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** The label column's box: every row, none, or a dash for some. */
function AllRows({
  included,
  total,
  onChange,
  label,
}: {
  included: number;
  total: number;
  onChange: (on: boolean) => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const all = total > 0 && included === total;
  const some = included > 0 && !all;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={all}
      aria-checked={some ? "mixed" : all}
      onChange={() => onChange(!all)}
      aria-label={label}
    />
  );
}
