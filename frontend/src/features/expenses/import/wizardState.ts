import { add, sum } from "@/shared/decimal";
import type { ImportIn, ImportPreview } from "../api";

type Sheet = ImportPreview["sheets"][number];
/** A category id, "skip", or "" while the row is still undecided. */
export type LineChoice = string;
export type SheetChoice = {
  include: boolean;
  monthOverrides: Record<number, number | null>;
  mapping: Record<string, LineChoice>;
};
export type Choices = Record<string, SheetChoice>;

// A column headed like a total is the other columns added up: it starts as Skip.
const TOTAL_HEADER = /^\s*(total|totals|totais|soma|subtotal)\s*$/i;

export function initialSheetChoice(s: Sheet): SheetChoice {
  return {
    include: true,
    monthOverrides: Object.fromEntries(
      s.headers
        .filter((h) => h.month == null && TOTAL_HEADER.test(h.text))
        .map((h) => [h.index, null]),
    ),
    mapping: Object.fromEntries(
      s.lines.map((l) => [
        l.label,
        // Totals, formulas and headings with no figures start unticked.
        l.formula_cells.length ||
        l.suggested_skip ||
        Object.keys(l.values).length === 0
          ? "skip"
          : (l.suggested_category_id ?? ""),
      ]),
    ),
  };
}

/** Columns with anything in them: a column that is empty all the way down is never shown. */
export const visibleHeaders = (s: Sheet) =>
  s.headers.filter((h) =>
    s.lines.some(
      (l) =>
        String(h.index) in l.values ||
        l.formula_cells.length > 0 ||
        l.unreadable_cells.length > 0,
    ),
  );

/** Columns still waiting for a month, or a Skip: no month was read and none was chosen. */
export const unsetColumns = (s: Sheet, choice: SheetChoice) =>
  visibleHeaders(s).filter(
    (h) =>
      h.month == null &&
      !(h.index in choice.monthOverrides) &&
      s.lines.some((l) => String(h.index) in l.values),
  );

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

/**
 * The month a header lands in. A hand-made choice always wins; otherwise a header that
 * carries a year only counts when it is the import year (no year given: no filtering).
 */
export function monthFor(
  sheet: Sheet,
  choice: SheetChoice,
  headerIndex: number,
  year?: number,
): number | null {
  if (headerIndex in choice.monthOverrides)
    return choice.monthOverrides[headerIndex] ?? null;
  const header = sheet.headers.find((h) => h.index === headerIndex);
  if (!header) return null;
  if (year !== undefined && header.year != null && header.year !== year)
    return null;
  return header.month ?? null;
}

/** Headers left out because they name a month of another year (and were not assigned by hand). */
export const otherYearHeaders = (
  sheet: Sheet,
  choice: SheetChoice,
  year: number,
) =>
  sheet.headers.filter(
    (h) =>
      h.month != null &&
      h.year != null &&
      h.year !== year &&
      !(h.index in choice.monthOverrides),
  );

/** Months that more than one header of an included sheet lands in. Summing them would double the figure. */
export function duplicateMonths(p: ImportPreview, c: Choices, year: number) {
  return includedSheets(p, c).flatMap((s) => {
    const choice = sheetChoice(c, s.name);
    const byMonth = new Map<number, number>();
    const dupes = new Set<number>();
    for (const h of s.headers) {
      const month = monthFor(s, choice, h.index, year);
      if (month === null) continue;
      if (byMonth.has(month)) dupes.add(month);
      byMonth.set(month, h.index);
    }
    return [...dupes]
      .sort((a, b) => a - b)
      .map((month) => ({ sheet: s.name, month }));
  });
}

/** The year most of the sheets' dated headers name (the later one on a tie), to preselect as the import year. */
export function dominantYear(p: ImportPreview): number | null {
  const counts = new Map<number, number>();
  for (const s of p.sheets)
    for (const h of s.headers)
      if (h.month != null && h.year != null)
        counts.set(h.year, (counts.get(h.year) ?? 0) + 1);
  let best: number | null = null;
  for (const [y, n] of counts)
    if (
      best === null ||
      n > (counts.get(best) ?? 0) ||
      (n === (counts.get(best) ?? 0) && y > best)
    )
      best = y;
  return best;
}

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
  year: number,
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
        const month = monthFor(s, sheetChoice(c, s.name), Number(index), year);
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
  year: number,
) {
  const out: Record<number, string> = {};
  for (const line of mappedLines(p, c, conflictChoice, year))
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
    lines: mappedLines(p, c, o.conflictChoice, o.year),
  };
}

/** Per month: what the matched expense categories spent and what income categories earned. */
export function monthFlows(
  p: ImportPreview,
  c: Choices,
  conflictChoice: Record<string, string>,
  kindOf: (categoryId: string) => "expense" | "income",
  year: number,
) {
  const out: Record<number, { spent: string; income: string }> = {};
  for (const line of mappedLines(p, c, conflictChoice, year)) {
    const key = kindOf(line.category_id) === "income" ? "income" : "spent";
    for (const [month, value] of Object.entries(line.values)) {
      const row = (out[Number(month)] ??= { spent: "0", income: "0" });
      row[key] = add(row[key], value);
    }
  }
  return out;
}
