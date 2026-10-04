import type { ImportPreview } from "../api";
import {
  conflicts,
  duplicateMonths,
  initialChoices,
  monthFor,
  monthTotals,
  pendingConflicts,
  toImportIn,
  undecided,
  type SheetChoice,
} from "./wizardState";

const choicesFor = (p: ImportPreview) =>
  initialChoices(p) as Record<"Resumo" | "Electricity", SheetChoice>;

const preview: ImportPreview = {
  kind: "xlsx",
  delimiter: null,
  decimal_separator: ",",
  sheets: [
    {
      name: "Resumo",
      orientation: "columns",
      warnings: [],
      headers: [
        { index: 1, text: "Jan", month: 1, suggested_skip: false },
        { index: 2, text: "Fev", month: 2, suggested_skip: false },
        { index: 3, text: "??", month: null, suggested_skip: false },
      ],
      lines: [
        {
          label: "Food",
          values: { "1": "100.00", "2": "110.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: "c-food",
          suggested_skip: false,
        },
        {
          label: "Electricity",
          values: { "1": "60.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: null,
          suggested_skip: false,
        },
        {
          label: "Total",
          values: { "1": "160.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: null,
          suggested_skip: true,
        },
        {
          label: "Broken",
          values: {},
          formula_cells: ["B5"],
          unreadable_cells: [],
          suggested_category_id: null,
          suggested_skip: false,
        },
      ],
    },
    {
      name: "Electricity",
      orientation: "rows",
      warnings: [],
      headers: [
        { index: 1, text: "2026-01-01", month: 1, suggested_skip: false },
      ],
      lines: [
        {
          label: "Cost",
          values: { "1": "61.02" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: null,
          suggested_skip: false,
        },
        {
          label: "kWh",
          values: { "1": "210.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: null,
          suggested_skip: false,
        },
      ],
    },
  ],
};

test("initial choices follow suggestions and skip totals and formula rows", () => {
  const c = choicesFor(preview);
  expect(c.Resumo.mapping).toEqual({
    Food: "c-food",
    Electricity: "",
    Total: "skip",
    Broken: "skip",
  });
  expect(undecided(preview, c)).toEqual([
    { sheet: "Resumo", label: "Electricity" },
    { sheet: "Electricity", label: "Cost" },
    { sheet: "Electricity", label: "kWh" },
  ]);
});

test("month overrides place unrecognised headers", () => {
  const c = choicesFor(preview);
  expect(monthFor(preview.sheets[0]!, c.Resumo, 3)).toBeNull();
  c.Resumo.monthOverrides[3] = 3;
  expect(monthFor(preview.sheets[0]!, c.Resumo, 3)).toBe(3);
});

test("the same category from two sheets is a conflict until one sheet is chosen", () => {
  const c = choicesFor(preview);
  c.Resumo.mapping.Electricity = "c-elec";
  c.Electricity.mapping = { Cost: "c-elec", kWh: "skip" };
  expect(conflicts(preview, c)).toEqual([
    { categoryId: "c-elec", sheets: ["Resumo", "Electricity"] },
  ]);
  const body = toImportIn(preview, c, {
    fileName: "2026.xlsx",
    year: 2026,
    months: [1, 2],
    conflictChoice: { "c-elec": "Electricity" },
  });
  expect(body.lines).toEqual([
    {
      sheet: "Resumo",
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
  expect(monthTotals(preview, c, { "c-elec": "Electricity" }, 2026)).toEqual({
    1: "161.0200",
    2: "110.0000",
  });
});

test("an excluded sheet contributes nothing", () => {
  const c = choicesFor(preview);
  c.Electricity.include = false;
  expect(undecided(preview, c).every((u) => u.sheet === "Resumo")).toBe(true);
});

test("a stale conflict choice no longer resolves the conflict", () => {
  const c = choicesFor(preview);
  c.Resumo.mapping.Electricity = "c-elec";
  c.Electricity.mapping = { Cost: "c-elec", kWh: "skip" };
  const stale = { "c-elec": "Electricity" };
  expect(pendingConflicts(preview, c, stale)).toEqual([]);
  c.Electricity.include = false;
  // Only one sheet maps it now: no conflict, and the choice must not drop the Resumo line.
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
    { categoryId: "c-elec", sheets: ["Resumo", "Electricity"] },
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

const twoYears: ImportPreview = {
  ...preview,
  sheets: [
    {
      name: "Resumo",
      orientation: "columns",
      warnings: [],
      headers: [
        {
          index: 1,
          text: "Jan 2025",
          month: 1,
          year: 2025,
          suggested_skip: false,
        },
        {
          index: 2,
          text: "Jan 2026",
          month: 1,
          year: 2026,
          suggested_skip: false,
        },
        { index: 3, text: "Feb", month: 2, suggested_skip: false },
      ],
      lines: [
        {
          label: "Food",
          values: { "1": "10.00", "2": "20.00", "3": "30.00" },
          formula_cells: [],
          unreadable_cells: [],
          suggested_category_id: "c-food",
          suggested_skip: false,
        },
      ],
    },
  ],
};

test("only headers of the import year are placed, never summed with another year", () => {
  const c = initialChoices(twoYears);
  expect(duplicateMonths(twoYears, c, 2026)).toEqual([]);
  expect(monthTotals(twoYears, c, {}, 2026)).toEqual({
    1: "20.0000",
    2: "30.0000",
  });
  expect(monthTotals(twoYears, c, {}, 2025)).toEqual({
    1: "10.0000",
    2: "30.0000",
  });
});

test("two headers mapped to one month, by override, are a duplicate and are not summed", () => {
  const c = initialChoices(twoYears);
  c.Resumo!.monthOverrides[1] = 1; // hand-assign the 2025 column to January as well
  expect(duplicateMonths(twoYears, c, 2026)).toEqual([
    { sheet: "Resumo", month: 1 },
  ]);
  const line = toImportIn(twoYears, c, {
    fileName: "f",
    year: 2026,
    months: [1],
    conflictChoice: {},
  }).lines[0]!;
  expect(line.values[1]).toBe("10.00");
});

test("two undated headers detected as the same month are a duplicate", () => {
  const sheet = {
    ...twoYears.sheets[0]!,
    headers: [
      { index: 1, text: "Jan", month: 1, suggested_skip: false },
      { index: 2, text: "Jan", month: 1, suggested_skip: false },
    ],
  };
  const p = { ...twoYears, sheets: [sheet] };
  expect(duplicateMonths(p, initialChoices(p), 2026)).toEqual([
    { sheet: "Resumo", month: 1 },
  ]);
});
