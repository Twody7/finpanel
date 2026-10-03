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

export function initialSheetChoice(s: Sheet): SheetChoice {
  return {
    include: true,
    monthOverrides: {},
    mapping: Object.fromEntries(
      s.lines.map((l) => [
        l.label,
        l.formula_cells.length || l.suggested_skip
          ? "skip"
          : (l.suggested_category_id ?? ""),
      ]),
    ),
  };
}

export function initialChoices(p: ImportPreview): Choices {
  return Object.fromEntries(
    p.sheets.map((s) => [s.name, initialSheetChoice(s)]),
  );
}

export function monthFor(
  sheet: Sheet,
  choice: SheetChoice,
  headerIndex: number,
): number | null {
  if (headerIndex in choice.monthOverrides)
    return choice.monthOverrides[headerIndex] ?? null;
  return sheet.headers.find((h) => h.index === headerIndex)?.month ?? null;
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
        const month = monthFor(s, sheetChoice(c, s.name), Number(index));
        if (month === null) continue;
        const prior = values[month];
        values[month] = prior === undefined ? value : add(prior, value);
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
