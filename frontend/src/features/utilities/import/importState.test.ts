import { utilityFixture, WATER_ID } from "../fixtures";
import {
  initialChoices,
  problems,
  setRole,
  toCommit,
  type Choices,
  type Preview,
  type SheetChoice,
} from "./importState";

// Invented utilities and figures only.
type Sheet = Preview["sheets"][number];
type Line = Sheet["lines"][number];
const line = (label: string, o: Partial<Line> = {}): Line => ({
  label,
  values: {},
  texts: { "0": label },
  formula_cells: [],
  unreadable_cells: [],
  suggested_category_id: null,
  ...o,
});
const headers = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    index: i,
    text: String.fromCharCode(65 + i),
  }));
const sheet = (name: string, lines: Line[]): Sheet => ({
  name,
  orientation: "columns",
  headers: headers(5),
  lines,
  warnings: [],
});

const POWER = utilityFixture();
const WATER = utilityFixture({
  category_id: WATER_ID,
  name: "Water",
  emoji: "💧",
  unit: null,
});
const UTILITIES = [POWER, WATER];

const preview: Preview = {
  kind: "xlsx",
  delimiter: null,
  decimal_separator: ".",
  sheets: [
    sheet("Power", [
      line("Month", { texts: { "0": "Month", "1": "Jan", "2": "Feb" } }),
      line("kWh", { values: { "1": "288.0000", "2": "301.5000" } }),
      line("Bill", { values: { "1": "61.2000", "3": "58.0000" } }),
    ]),
    sheet("Water", [
      line("m3", { values: { "1": "-4.0000", "2": "9.0000" } }),
      line("Paid", { values: { "1": "12.0000", "2": "13.0000" } }),
    ]),
  ],
  suggested: { Power: POWER.category_id, Water: null },
};

const choice = (o: Partial<SheetChoice> = {}): SheetChoice => ({
  categoryId: "",
  roles: {},
  monthOverrides: {},
  ...o,
});

test("a sheet named like a utility starts on it; the rest start on Choose", () => {
  const c = initialChoices(preview);
  expect(c.Power?.categoryId).toBe(POWER.category_id);
  expect(c.Water?.categoryId).toBe("");
  // Every row starts at "—": the rows' words are never guessed from.
  expect(c.Power?.roles).toEqual({});
});

test("choosing Used on a row resets the previous Used row", () => {
  let c = setRole(choice(), "kWh", "used");
  c = setRole(c, "Bill", "paid");
  expect(c.roles).toEqual({ kWh: "used", Bill: "paid" });
  c = setRole(c, "Bill", "used");
  // One Used and one Paid per sheet: Bill takes Used, kWh goes back to "—".
  expect(c.roles).toEqual({ kWh: "none", Bill: "used" });
  c = setRole(c, "kWh", "none");
  expect(c.roles).toEqual({ kWh: "none", Bill: "used" });
});

test("toCommit sends only cells with values", () => {
  const c: Choices = {
    Power: choice({
      categoryId: POWER.category_id,
      roles: { kWh: "used", Bill: "paid" },
      // B is January, C February, D March; E is skipped.
      monthOverrides: { 1: 1, 2: 2, 3: 3, 4: null },
    }),
    Water: choice({ categoryId: "skip" }),
  };
  const sheets = toCommit(preview, c, UTILITIES);
  expect(sheets).toEqual([
    {
      sheet: "Power",
      category_id: POWER.category_id,
      consumption: { "1": "288.0000", "2": "301.5000" },
      // Paid has nothing in February: the key is absent, never null.
      paid: { "1": "61.2000", "3": "58.0000" },
    },
  ]);
  expect("2" in sheets[0]!.paid).toBe(false);
});

test("toCommit leaves out the Used row of a utility with no unit", () => {
  const c: Choices = {
    Power: choice({ categoryId: "skip" }),
    Water: choice({
      categoryId: WATER_ID,
      roles: { m3: "used", Paid: "paid" },
      monthOverrides: { 1: 1, 2: 2 },
    }),
  };
  expect(toCommit(preview, c, UTILITIES)).toEqual([
    {
      sheet: "Water",
      category_id: WATER_ID,
      consumption: {},
      paid: { "1": "12.0000", "2": "13.0000" },
    },
  ]);
});

test("problems flags two sheets on one utility, a negative Used, a value in a future month, a Used row for a utility with no unit, and a sheet with no role", () => {
  const today = new Date(2026, 1, 10); // February 2026
  const twice: Choices = {
    Power: choice({
      categoryId: POWER.category_id,
      roles: { kWh: "used", Bill: "paid" },
      // D (Bill's 58.00) falls in March: still to come.
      monthOverrides: { 1: 1, 2: 2, 3: 3 },
    }),
    Water: choice({
      categoryId: POWER.category_id,
      roles: { m3: "used" },
      monthOverrides: { 1: 1, 2: 2 },
    }),
  };
  const found = problems(preview, twice, UTILITIES, 2026, today);
  expect(found).toEqual(
    expect.arrayContaining([
      {
        sheet: "Power",
        kind: "twice",
        tone: "danger",
        categoryId: POWER.category_id,
        other: "Water",
      },
      {
        sheet: "Water",
        kind: "twice",
        tone: "danger",
        categoryId: POWER.category_id,
        other: "Power",
      },
      { sheet: "Power", kind: "future", tone: "danger", months: [3] },
      { sheet: "Water", kind: "negative", tone: "danger", cells: ["B"] },
    ]),
  );
  expect(found).toHaveLength(4);
  // Last year: no month is still to come.
  expect(
    problems(preview, twice, UTILITIES, 2025, today).some(
      (p) => p.kind === "future",
    ),
  ).toBe(false);

  const water: Choices = {
    Power: choice({ categoryId: POWER.category_id }),
    Water: choice({
      categoryId: WATER_ID,
      roles: { Paid: "used" },
      monthOverrides: { 1: 1, 2: 2 },
    }),
  };
  expect(problems(preview, water, UTILITIES, 2026, today)).toEqual([
    { sheet: "Power", kind: "noRow", tone: "warning" },
    { sheet: "Water", kind: "noUnit", tone: "warning", categoryId: WATER_ID },
  ]);

  // A skipped sheet raises nothing.
  expect(
    problems(
      preview,
      {
        Power: choice({ categoryId: "skip" }),
        Water: choice({ categoryId: "skip" }),
      },
      UTILITIES,
      2026,
      today,
    ),
  ).toEqual([]);
});

test("a negative cell in a skipped column, or an empty future cell, raises nothing", () => {
  const today = new Date(2026, 0, 15); // January 2026
  const c: Choices = {
    Power: choice({ categoryId: "skip" }),
    Water: choice({
      categoryId: WATER_ID,
      roles: { m3: "used", Paid: "paid" },
      // B (the -4) skipped; C holds 9 and 13 in February, still to come.
      monthOverrides: { 1: null, 2: 2 },
    }),
  };
  const water = problems(
    preview,
    c,
    [POWER, { ...WATER, unit: "m³" }],
    2026,
    today,
  );
  expect(water).toEqual([
    { sheet: "Water", kind: "future", tone: "danger", months: [2] },
  ]);
});
