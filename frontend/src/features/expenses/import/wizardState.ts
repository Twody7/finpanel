import { add, sum } from "@/shared/decimal";
import type { ImportIn, ImportPreview } from "../api";

export type Sheet = ImportPreview["sheets"][number];
/** A category id, "skip", or "" while the row is still undecided. */
export type LineChoice = string;
export type SheetChoice = {
  include: boolean;
  monthOverrides: Record<number, number | null>;
  mapping: Record<string, LineChoice>;
};
export type Choices = Record<string, SheetChoice>;

export function initialSheetChoice(s: Sheet): SheetChoice {
  return {
    include: true,
    // Which column holds which month is the person's choice: nothing is preset.
    monthOverrides: {},
    mapping: Object.fromEntries(
      s.lines.map((l) => [
        l.label,
        // Rows with no figures (titles, the row of month names, headings) and formulas start
        // unticked; a totals row is unticked by the person.
        l.formula_cells.length || Object.keys(l.values).length === 0
          ? "skip"
          : (l.suggested_category_id ?? ""),
      ]),
    ),
  };
}

const cellIn = (l: Sheet["lines"][number], index: number) =>
  String(index) in l.values || String(index) in l.texts;

/**
 * The part of a sheet's choice the grid reads: which month each column was given. Another
 * import (Utilities) keeps its own rows' choice and passes `included` alongside.
 */
export type ColumnChoice = {
  monthOverrides: Record<number, number | null>;
  mapping?: Record<string, LineChoice>;
};
/** Whether a row is brought in, by its label. */
export type LineIncluded = (label: string) => boolean;
/** Expenses' rule: a row is brought in unless it is skipped. */
const mapped =
  (choice: ColumnChoice): LineIncluded =>
  (label) =>
    choice.mapping?.[label] !== "skip";

/** Columns with anything in them: a column that is empty all the way down is never shown. */
export const visibleHeaders = (s: Sheet) =>
  s.headers.filter((h) => s.lines.some((l) => cellIn(l, h.index)));

/**
 * A column holding an amount in a row being imported: it needs a month, or a Skip. A number
 * only in unticked rows (a year in a title row, say) asks for nothing.
 */
export const hasNumbers = (
  s: Sheet,
  choice: ColumnChoice,
  index: number,
  included: LineIncluded = mapped(choice),
) => s.lines.some((l) => included(l.label) && String(index) in l.values);

/** The month a column was given; Skip, or no choice yet, is null. */
export const monthFor = (choice: ColumnChoice, index: number): number | null =>
  choice.monthOverrides[index] ?? null;

/** Columns of amounts still waiting for a month or a Skip. Text-only columns count as Skip. */
export const unsetColumns = (
  s: Sheet,
  choice: ColumnChoice,
  included: LineIncluded = mapped(choice),
) =>
  visibleHeaders(s).filter(
    (h) =>
      hasNumbers(s, choice, h.index, included) &&
      !(h.index in choice.monthOverrides),
  );

/**
 * What "Fill next columns" would do after a month was chosen for `from`: the columns of
 * amounts right after it that are still unset, given the following months in order (past
 * December into January), stopping at the first gap (a column already decided, or one with no
 * amounts), at a month already used in the sheet, or once twelve months are placed. Nothing
 * can tell a totals column apart, so the button names the columns it will fill.
 */
export function fillPlan(
  s: Sheet,
  choice: ColumnChoice,
  from: number,
  included: LineIncluded = mapped(choice),
): [number, number][] {
  const start = monthFor(choice, from);
  if (start === null) return [];
  const used = new Set(
    Object.values(choice.monthOverrides).filter((m): m is number => m !== null),
  );
  const after = visibleHeaders(s).filter((h) => h.index > from);
  const plan: [number, number][] = [];
  let month = start;
  for (const h of after) {
    if (
      !hasNumbers(s, choice, h.index, included) ||
      h.index in choice.monthOverrides ||
      used.size + plan.length >= 12
    )
      break;
    month = (month % 12) + 1;
    if (used.has(month)) break;
    plan.push([h.index, month]);
  }
  return plan;
}

/** Months more than one column of a sheet was given, in order. Summing them would double the figure. */
export function columnDuplicates(s: Sheet, choice: ColumnChoice): number[] {
  const seen = new Set<number>();
  const dupes = new Set<number>();
  for (const h of s.headers) {
    const month = monthFor(choice, h.index);
    if (month === null) continue;
    if (seen.has(month)) dupes.add(month);
    seen.add(month);
  }
  return [...dupes].sort((a, b) => a - b);
}

/** A row is imported unless it is skipped. */
export const lineIncluded = (choice: SheetChoice, label: string) =>
  choice.mapping[label] !== "skip";

/** Ticking a row back gives it its suggested category, or leaves it for the Match step. */
export const lineChoice = (line: Sheet["lines"][number], on: boolean) =>
  on ? (line.suggested_category_id ?? "") : "skip";

export function initialChoices(p: ImportPreview): Choices {
  return Object.fromEntries(
    p.sheets.map((s) => [s.name, initialSheetChoice(s)]),
  );
}

/** Months that more than one column of an included sheet was given. Summing them would double the figure. */
export const duplicateMonths = (p: ImportPreview, c: Choices) =>
  includedSheets(p, c).flatMap((s) =>
    columnDuplicates(s, sheetChoice(c, s.name)).map((month) => ({
      sheet: s.name,
      month,
    })),
  );

const NONE: SheetChoice = { include: false, monthOverrides: {}, mapping: {} };
export const sheetChoice = (c: Choices, sheet: string): SheetChoice =>
  c[sheet] ?? NONE;

export const includedSheets = (p: ImportPreview, c: Choices) =>
  p.sheets.filter((s) => sheetChoice(c, s.name).include);

export const undecided = (p: ImportPreview, c: Choices) =>
  includedSheets(p, c).flatMap((s) =>
    s.lines
      .filter((l) => sheetChoice(c, s.name).mapping[l.label] === "")
      .map((l) => ({ sheet: s.name, label: l.label })),
  );

export function conflicts(p: ImportPreview, c: Choices) {
  const sheetsByCategory = new Map<string, string[]>();
  for (const s of includedSheets(p, c))
    for (const l of s.lines) {
      const choice = sheetChoice(c, s.name).mapping[l.label];
      if (!choice || choice === "skip") continue;
      const list = sheetsByCategory.get(choice) ?? [];
      if (!list.includes(s.name)) list.push(s.name);
      sheetsByCategory.set(choice, list);
    }
  return [...sheetsByCategory.entries()]
    .filter(([, sheets]) => sheets.length > 1)
    .map(([categoryId, sheets]) => ({ categoryId, sheets }));
}

/** Conflicts still waiting for a choice: none made, or one naming a sheet that no longer clashes. */
export const pendingConflicts = (
  p: ImportPreview,
  c: Choices,
  conflictChoice: Record<string, string>,
) =>
  conflicts(p, c).filter(
    (x) => !x.sheets.includes(conflictChoice[x.categoryId] ?? ""),
  );

function mappedLines(
  p: ImportPreview,
  c: Choices,
  conflictChoice: Record<string, string>,
) {
  const clashing = new Set(conflicts(p, c).map((x) => x.categoryId));
  return includedSheets(p, c).flatMap((s) =>
    s.lines.flatMap((l) => {
      const categoryId = sheetChoice(c, s.name).mapping[l.label];
      if (!categoryId || categoryId === "skip") return [];
      if (clashing.has(categoryId) && conflictChoice[categoryId] !== s.name)
        return [];
      const values: Record<number, string> = {};
      for (const [index, value] of Object.entries(l.values)) {
        const month = monthFor(sheetChoice(c, s.name), Number(index));
        // Two headers in one month are a validation error (duplicateMonths), never a sum.
        if (month === null || month in values) continue;
        values[month] = value;
      }
      return [
        { sheet: s.name, label: l.label, category_id: categoryId, values },
      ];
    }),
  );
}

export function monthTotals(
  p: ImportPreview,
  c: Choices,
  conflictChoice: Record<string, string>,
) {
  const out: Record<number, string> = {};
  for (const line of mappedLines(p, c, conflictChoice))
    for (const [month, value] of Object.entries(line.values))
      out[Number(month)] = sum([out[Number(month)] ?? "0", value]);
  return out;
}

export function toImportIn(
  p: ImportPreview,
  c: Choices,
  o: {
    fileName: string;
    year: number;
    months: number[];
    conflictChoice: Record<string, string>;
  },
): ImportIn {
  return {
    file_name: o.fileName,
    year: o.year,
    months: [...o.months].sort((a, b) => a - b),
    lines: mappedLines(p, c, o.conflictChoice),
  };
}

/** Per month: what the matched expense categories spent and what income categories earned. */
export function monthFlows(
  p: ImportPreview,
  c: Choices,
  conflictChoice: Record<string, string>,
  kindOf: (categoryId: string) => "expense" | "income",
) {
  const out: Record<number, { spent: string; income: string }> = {};
  for (const line of mappedLines(p, c, conflictChoice)) {
    const key = kindOf(line.category_id) === "income" ? "income" : "spent";
    for (const [month, value] of Object.entries(line.values)) {
      const row = (out[Number(month)] ??= { spent: "0", income: "0" });
      row[key] = add(row[key], value);
    }
  }
  return out;
}
