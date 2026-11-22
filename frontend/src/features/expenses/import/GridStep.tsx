import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsDown, ChevronsRight } from "lucide-react";
import { displayLocale } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { ScrollRegion } from "@/shared/ui/ScrollRegion";
import { Select } from "@/shared/ui/Select";
import { TD, TH, TR } from "@/shared/ui/Table";
import { formatDecimal } from "./figures";
import { OPTION_ROW } from "./UploadStep";
import type { ImportPreview } from "../api";
import {
  duplicateMonths,
  fillPlan,
  hasNumbers,
  includedSheets,
  lineChoice,
  lineIncluded,
  monthFor,
  sheetChoice,
  unsetColumns,
  visibleHeaders,
  type Choices,
  type ColumnChoice,
  type LineIncluded,
  type Sheet,
} from "./wizardState";

/** Three letters, capitalised and without Intl's trailing dot ("fev." → "Fev"). */
export function useShortMonth() {
  const { i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  return (m: number) => {
    const s = new Intl.DateTimeFormat(vocab, {
      month: "short",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(2000, m - 1, 1)))
      .replace(/\.$/, "");
    return s.charAt(0).toLocaleUpperCase(vocab) + s.slice(1);
  };
}

/** A CSV's decimal mark: the file is read again with the other one. */
export function DecimalField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (d: "," | ".") => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      label={t("expenses.import.decimal")}
      className="max-w-xs"
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value as "," | ".")}
      options={[
        { value: ",", label: t("expenses.import.decimalComma") },
        { value: ".", label: t("expenses.import.decimalDot") },
      ]}
    />
  );
}

/** "Months go across" / "Months go down": the sheet is read again turned. */
export function OrientationField({
  sheet,
  disabled,
  onChange,
}: {
  sheet: Sheet;
  disabled: boolean;
  onChange: (o: "columns" | "rows") => void;
}) {
  const { t } = useTranslation();
  // Per field, not per sheet: two Utilities groups can show one sheet's layout, and a shared
  // name would make their radios one group.
  const name = useId();
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1 text-sm font-medium text-text">
        {t("expenses.import.orientation")}
      </legend>
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-6">
        {(["columns", "rows"] as const).map((o) => (
          <label key={o} className={OPTION_ROW}>
            <input
              type="radio"
              name={name}
              checked={sheet.orientation === o}
              onChange={() => onChange(o)}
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
  );
}

/** Cells the file holds as formulas with no result, or as numbers that can't be read. */
export function CellAlerts({ sheet }: { sheet: Sheet }) {
  const { t } = useTranslation();
  const formulas = sheet.lines.flatMap((l) => l.formula_cells);
  const unreadable = sheet.lines.flatMap((l) => l.unreadable_cells);
  return (
    <>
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
    </>
  );
}

type Props = {
  preview: ImportPreview;
  choices: Choices;
  busy: boolean;
  error: string | null;
  onDecimal: (d: "," | ".") => void;
  onOrientation: (sheet: string, o: "columns" | "rows") => void;
  /** Months for columns, by column index; null is Skip. */
  onMonths: (sheet: string, months: Record<number, number | null>) => void;
  /** Rows to import or skip, by label: the same choice the Match step makes. */
  onLines: (sheet: string, changes: Record<string, string>) => void;
};

/**
 * The sheet as it is, for the person to say which column (or row) holds which month and which
 * rows to bring in. Nothing is guessed from the words in it, in any language.
 */
export function GridStep({
  preview,
  choices,
  busy,
  error,
  onDecimal,
  onOrientation,
  onMonths,
  onLines,
}: Props) {
  const { t } = useTranslation();
  const shortMonth = useShortMonth();
  const [announced, setAnnounced] = useState("");

  const duplicates = duplicateMonths(preview, choices);
  const nothingTicked = !includedSheets(preview, choices).some((s) =>
    s.lines.some((l) => lineIncluded(sheetChoice(choices, s.name), l.label)),
  );
  return (
    <div className="flex flex-col gap-6">
      {error && (
        <Alert tone="danger" role="alert" className="max-w-prose">
          {error}
        </Alert>
      )}
      {preview.kind === "csv" && (
        <DecimalField
          value={preview.decimal_separator}
          disabled={busy}
          onChange={onDecimal}
        />
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announced}
      </div>
      <div className="flex flex-col divide-y divide-border">
        {includedSheets(preview, choices).map((s) => {
          const choice = sheetChoice(choices, s.name);
          const unset = unsetColumns(s, choice);
          const included = s.lines.filter((l) => lineIncluded(choice, l.label));
          return (
            <section
              key={s.name}
              className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0"
            >
              {preview.sheets.length > 1 && (
                <h3 className="text-base font-semibold text-text">{s.name}</h3>
              )}
              <OrientationField
                sheet={s}
                disabled={busy}
                onChange={(o) => onOrientation(s.name, o)}
              />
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
                      month: shortMonth(d.month),
                    })}
                  </Alert>
                ))}
              <CellAlerts sheet={s} />
              {unset.length > 0 && (
                <Alert tone="warning" className="max-w-prose">
                  {t("expenses.import.chooseMonths", { count: unset.length })}
                </Alert>
              )}
              <p className="max-w-prose text-sm text-text-muted">
                {t(
                  s.orientation === "columns"
                    ? "expenses.import.gridHelp"
                    : "expenses.import.gridHelpRows",
                )}
              </p>
              <SheetGrid
                sheet={s}
                choice={choice}
                included={(label) => lineIncluded(choice, label)}
                onMonths={(months) => onMonths(s.name, months)}
                onAnnounce={setAnnounced}
                corner={
                  <label className="inline-flex min-h-6 items-center gap-2">
                    <AllRows
                      included={included.length}
                      total={s.lines.length}
                      onChange={(on) =>
                        onLines(
                          s.name,
                          Object.fromEntries(
                            s.lines.map((l) => [l.label, lineChoice(l, on)]),
                          ),
                        )
                      }
                      label={t("expenses.import.allRows")}
                    />
                  </label>
                }
                rowControl={(l) => (
                  <label className="inline-flex min-h-6 min-w-6 cursor-pointer items-center">
                    <input
                      type="checkbox"
                      checked={lineIncluded(choice, l.label)}
                      onChange={(e) =>
                        onLines(s.name, {
                          [l.label]: lineChoice(l, e.target.checked),
                        })
                      }
                      aria-label={t("expenses.import.importRow", {
                        row: l.label,
                      })}
                    />
                  </label>
                )}
              />
              {/* What will land, said once: the guard against counting a total twice. */}
              <p className="text-sm text-text-muted">
                {t("expenses.import.willImport", {
                  rows: included.length,
                  total: s.lines.length,
                  count: importedMonths(s, choice),
                })}
              </p>
            </section>
          );
        })}
      </div>
      {nothingTicked && (
        <Alert tone="warning" className="max-w-prose">
          {t("expenses.import.noRowsTicked")}
        </Alert>
      )}
    </div>
  );
}

/** How many months the sheet's columns were given. */
export const importedMonths = (s: Sheet, choice: ColumnChoice) =>
  new Set(
    visibleHeaders(s)
      .map((h) => monthFor(choice, h.index))
      .filter((m) => m !== null),
  ).size;

/**
 * The sheet as read: a quiet inner panel, scrolling on its own; the month row and the row
 * controls stay in view while it scrolls. Each column's header holds its month select (and,
 * once one is chosen, "Fill … as …"); each row starts with `rowControl`, the importer's own
 * choice for the row (Expenses: a checkbox; Utilities: the row's role).
 */
export function SheetGrid({
  sheet: s,
  choice,
  included,
  onMonths,
  onAnnounce,
  corner,
  rowControl,
  label,
}: {
  sheet: Sheet;
  choice: ColumnChoice;
  included: LineIncluded;
  /** Months for columns, by column index; null is Skip. */
  onMonths: (months: Record<number, number | null>) => void;
  /** What a Fill did, for the caller's polite live region. */
  onAnnounce: (text: string) => void;
  /** The row controls' column header. */
  corner: ReactNode;
  rowControl: (line: Sheet["lines"][number]) => ReactNode;
  /** The region's name, when "Sheet {name}" isn't enough (two grids of one sheet). */
  label?: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const shortMonth = useShortMonth();
  const gridId = useId();
  const months = Array.from({ length: 12 }, (_, i) => ({
    value: String(i + 1),
    label: shortMonth(i + 1),
  }));
  const skip = { value: "skip", label: t("expenses.import.skipColumn") };
  const headers = visibleHeaders(s);
  const unset = unsetColumns(s, choice, included);
  const selectId = (index: number) => `${gridId}-month-${index}`;
  const textOf = (index: number) =>
    s.headers.find((h) => h.index === index)?.text ?? "";
  return (
    <ScrollRegion
      label={label ?? t("expenses.import.sheetRegion", { sheet: s.name })}
      hint={t("expenses.import.sheetWider")}
      className="max-h-[min(70vh,calc(100dvh-7rem))] min-h-64 rounded-md border border-border"
    >
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-20 bg-surface">
          <tr>
            <th
              className={`${TH} sticky left-0 z-30 border-r border-border bg-surface text-left`}
            >
              {corner}
            </th>
            {headers.map((h) => {
              const numbers = hasNumbers(s, choice, h.index, included);
              const isUnset = unset.includes(h);
              const month = monthFor(choice, h.index);
              const value = isUnset
                ? ""
                : month === null
                  ? "skip"
                  : String(month);
              const plan = numbers
                ? fillPlan(s, choice, h.index, included)
                : [];
              const first = plan[0];
              const last = plan[plan.length - 1];
              const span =
                first && last
                  ? {
                      from: textOf(first[0]),
                      to: textOf(last[0]),
                      first: shortMonth(first[1]),
                      last: shortMonth(last[1]),
                    }
                  : null;
              return (
                <th key={h.index} className={`${TH} py-2 text-right align-top`}>
                  <div className="flex flex-col items-end gap-1">
                    <span aria-hidden="true">{h.text}</span>
                    <Select
                      id={selectId(h.index)}
                      hideLabel
                      label={t(
                        s.orientation === "columns"
                          ? "expenses.import.monthForColumn"
                          : "expenses.import.monthForRow",
                        { name: h.text },
                      )}
                      aria-invalid={isUnset || undefined}
                      className={`min-w-28 ${isUnset ? "[&_select]:border-warning" : ""}`}
                      value={value}
                      onChange={(e) =>
                        onMonths({
                          [h.index]:
                            e.target.value === "skip"
                              ? null
                              : Number(e.target.value),
                        })
                      }
                      options={[
                        ...(isUnset
                          ? [
                              {
                                value: "",
                                label: t("expenses.import.chooseMonth"),
                              },
                            ]
                          : []),
                        skip,
                        ...months,
                      ]}
                    />
                    {/* After one month is chosen: the columns that follow, in
                        order, named so the range can be checked against the sheet. */}
                    {span && (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-describedby={selectId(h.index)}
                        className="whitespace-nowrap"
                        icon={
                          s.orientation === "columns" ? (
                            <ChevronsRight
                              aria-hidden="true"
                              className="h-3.5 w-3.5"
                            />
                          ) : (
                            <ChevronsDown
                              aria-hidden="true"
                              className="h-3.5 w-3.5"
                            />
                          )
                        }
                        onClick={() => {
                          onMonths(Object.fromEntries(plan));
                          onAnnounce(
                            t("expenses.import.filled", {
                              count: plan.length,
                              ...span,
                            }),
                          );
                          // The button goes once used: keep focus on this column.
                          document.getElementById(selectId(h.index))?.focus();
                        }}
                      >
                        {t("expenses.import.fill", {
                          count: plan.length,
                          ...span,
                        })}
                      </Button>
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {s.lines.map((l, n) => {
            const on = included(l.label);
            return (
              <tr key={`${l.label}-${n}`} className={TR}>
                <th
                  scope="row"
                  className={`${TD} sticky left-0 z-10 border-r border-border bg-surface text-left font-medium`}
                >
                  {rowControl(l)}
                </th>
                {headers.map((h) => {
                  const key = String(h.index);
                  const amount = l.values[key];
                  const counted =
                    on &&
                    amount !== undefined &&
                    monthFor(choice, h.index) !== null;
                  return (
                    <td
                      key={h.index}
                      className={`${TD} whitespace-nowrap ${amount !== undefined ? "text-right tabular-nums" : "text-left"} ${counted ? "text-text" : "text-text-muted"}`}
                    >
                      {amount !== undefined
                        ? formatDecimal(amount, locale)
                        : (l.texts[key] ?? "")}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** The row boxes' column header: every row, none, or a dash for some. */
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
