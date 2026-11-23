import type { ImportPreview } from "../api";
import {
  conflicts,
  duplicateMonths,
  fillPlan,
  initialChoices,
  monthFor,
  monthTotals,
  pendingConflicts,
  toImportIn,
  undecided,
  unsetColumns,
  type SheetChoice,
} from "./wizardState";

type Line = ImportPreview["sheets"][number]["lines"][number];
const line = (label: string, o: Partial<Line> = {}): Line => ({
  label,
  values: {},
  texts: { "0": label },
  formula_cells: [],
  unreadable_cells: [],
  suggested_category_id: null,
  ...o,
});
const letters = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    index: i,
    text: String.fromCharCode(65 + i),
  }));

const preview: ImportPreview = {
  kind: "xlsx",
  delimiter: null,
  decimal_separator: ",",
  sheets: [
    {
      name: "Summary",
      orientation: "columns",
      warnings: [],
      headers: letters(4),
      lines: [
        // The row of month names is text like any other row.
        line("Category", {
          texts: { "0": "Category", "1": "Jan", "2": "Feb", "3": "Notes" },
        }),
        line("Food", {
          values: { "1": "100.00", "2": "110.00" },
          suggested_category_id: "c-food",
        }),
        line("Electricity", { values: { "1": "60.00" } }),
        line("Total", { values: { "1": "160.00" } }),
        line("Broken", { formula_cells: ["B6"] }),
      ],
    },
    {
      name: "Electricity",
      orientation: "rows",
      warnings: [],
      headers: letters(2),
      lines: [
        line("Cost", { values: { "1": "61.02" } }),
        line("kWh", { values: { "1": "210.00" } }),
      ],
    },
  ],
};

const choicesFor = (p: ImportPreview) =>
  initialChoices(p) as Record<"Summary" | "Electricity", SheetChoice>;

test("nothing is guessed: rows with figures start ticked, months start unchosen", () => {
  const c = choicesFor(preview);
  expect(c.Summary.monthOverrides).toEqual({});
  // A totals row is a row with figures like any other: the person unticks it.
  expect(c.Summary.mapping).toEqual({
    Category: "skip",
    Food: "c-food",
    Electricity: "",
    Total: "",
    Broken: "skip",
  });
  // Columns of amounts wait for a month; a text-only column (labels, notes) is a Skip.
  expect(
    unsetColumns(preview.sheets[0]!, c.Summary).map((h) => h.text),
  ).toEqual(["B", "C"]);
  expect(monthFor(c.Summary, 3)).toBeNull();
});

test("a chosen month fills the following unset columns in order, and stops in time", () => {
  const sheet = {
    ...preview.sheets[0]!,
    headers: letters(15),
    lines: [
      line("Food", {
        values: Object.fromEntries(
          Array.from({ length: 14 }, (_, i) => [String(i + 1), "1.00"]),
        ),
      }),
    ],
  };
  const choice: SheetChoice = {
    include: true,
    monthOverrides: { 1: 4 }, // B is April: a year that starts in April
    mapping: {},
  };
  const plan = fillPlan(sheet, choice, 1);
  // Twelve months in all, wrapping past December, never a month twice; the 13th column
  // (a total, perhaps) is left for the person.
  expect(plan).toHaveLength(11);
  expect(plan[0]).toEqual([2, 5]);
  expect(plan.at(-1)).toEqual([12, 3]);
  // It stops at a column with no amounts: a gap is never jumped over to a later column.
  const gap = {
    ...sheet,
    lines: [
      line("Food", { values: { "1": "1.00", "2": "1.00", "4": "1.00" } }),
      line("Note", { texts: { "3": "n/a" } }),
    ],
  };
  expect(fillPlan(gap, { ...choice, monthOverrides: { 1: 1 } }, 1)).toEqual([
    [2, 2],
  ]);
  // And at a column already decided.
  expect(
    fillPlan(sheet, { ...choice, monthOverrides: { 1: 1, 4: null } }, 1),
  ).toEqual([
    [2, 2],
    [3, 3],
  ]);
});

test("the same category from two sheets is a conflict until one sheet is chosen", () => {
  const c = choicesFor(preview);
  c.Summary.monthOverrides = { 1: 1, 2: 2 };
  c.Electricity.monthOverrides = { 1: 1 };
  c.Summary.mapping.Electricity = "c-elec";
  c.Summary.mapping.Total = "skip";
  c.Electricity.mapping = { Cost: "c-elec", kWh: "skip" };
  expect(conflicts(preview, c)).toEqual([
    { categoryId: "c-elec", sheets: ["Summary", "Electricity"] },
  ]);
  const body = toImportIn(preview, c, {
    fileName: "2026.xlsx",
    year: 2026,
    months: [1, 2],
    conflictChoice: { "c-elec": "Electricity" },
  });
  expect(body.lines).toEqual([
    {
      sheet: "Summary",
      label: "Food",
      category_id: "c-food",
      values: { 1: "100.00", 2: "110.00" },
    },
    {
      sheet: "Electricity",
      label: "Cost",
      category_id: "c-elec",
      values: { 1: "61.02" },
    },
  ]);
  expect(monthTotals(preview, c, { "c-elec": "Electricity" })).toEqual({
    1: "161.0200",
    2: "110.0000",
  });
});

test("an excluded sheet contributes nothing", () => {
  const c = choicesFor(preview);
  c.Electricity.include = false;
  expect(undecided(preview, c).every((u) => u.sheet === "Summary")).toBe(true);
});

test("a stale conflict choice no longer resolves the conflict", () => {
  const c = choicesFor(preview);
  c.Summary.monthOverrides = { 1: 1 };
  c.Electricity.monthOverrides = { 1: 1 };
  c.Summary.mapping.Electricity = "c-elec";
  c.Summary.mapping.Total = "skip";
  c.Electricity.mapping = { Cost: "c-elec", kWh: "skip" };
  const stale = { "c-elec": "Electricity" };
  expect(pendingConflicts(preview, c, stale)).toEqual([]);
  c.Electricity.include = false;
  // Only one sheet maps it now: no conflict, and the choice must not drop the Summary line.
  expect(conflicts(preview, c)).toEqual([]);
  expect(
    toImportIn(preview, c, {
      fileName: "f",
      year: 2026,
      months: [1],
      conflictChoice: stale,
    }).lines.map((l) => l.label),
  ).toEqual(["Food", "Electricity"]);
  c.Electricity.include = true;
  const gone = { "c-elec": "Gone" };
  expect(pendingConflicts(preview, c, gone)).toEqual([
    { categoryId: "c-elec", sheets: ["Summary", "Electricity"] },
  ]);
  expect(
    toImportIn(preview, c, {
      fileName: "f",
      year: 2026,
      months: [1],
      conflictChoice: gone,
    }).lines.map((l) => l.label),
  ).toEqual(["Food"]);
});

test("two columns given one month are a duplicate and are not summed", () => {
  const c = choicesFor(preview);
  c.Summary.monthOverrides = { 1: 1, 2: 1 };
  c.Summary.mapping.Electricity = "skip";
  c.Summary.mapping.Total = "skip";
  expect(duplicateMonths(preview, c)).toEqual([{ sheet: "Summary", month: 1 }]);
  const food = toImportIn(preview, c, {
    fileName: "f",
    year: 2026,
    months: [1],
    conflictChoice: {},
  }).lines[0]!;
  expect(food.values[1]).toBe("100.00");
});

test("a number only in unticked rows (a year in a title row) asks for no month", () => {
  const sheet = {
    ...preview.sheets[0]!,
    lines: [
      line("Title", { values: { "0": "2026.00" }, texts: {} }),
      line("Food", { values: { "1": "10.00" } }),
    ],
  };
  const choice: SheetChoice = {
    include: true,
    monthOverrides: {},
    mapping: {},
  };
  expect(unsetColumns(sheet, choice).map((h) => h.text)).toEqual(["A", "B"]);
  choice.mapping.Title = "skip";
  expect(unsetColumns(sheet, choice).map((h) => h.text)).toEqual(["B"]);
});

test("another import passes which rows it brings in", () => {
  const sheet = {
    ...preview.sheets[0]!,
    lines: [
      line("Title", { values: { "0": "2026.00" }, texts: {} }),
      line("Used", { values: { "1": "10.00", "2": "12.00" } }),
    ],
  };
  // No mapping at all: the rows' choice is the caller's own.
  const choice = { monthOverrides: { 1: 3 } };
  const onlyUsed = (label: string) => label === "Used";
  expect(unsetColumns(sheet, choice, onlyUsed).map((h) => h.text)).toEqual([
    "C",
  ]);
  expect(fillPlan(sheet, choice, 1, onlyUsed)).toEqual([[2, 4]]);
  expect(unsetColumns(sheet, choice, () => false)).toEqual([]);
});
