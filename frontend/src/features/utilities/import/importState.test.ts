import { HEATING_ID, utilityFixture, WATER_ID } from "../fixtures";
import {
  chooseSheet,
  EMPTY_CHOICES,
  gate,
  NOT_IN_FILE,
  problems,
  setRole,
  toCommit,
  turnSheet,
  UNDECIDED,
  utilityChoice,
  type Choices,
  type Preview,
  type UtilityChoice,
} from "./importState";

// Invented utilities, sheets and figures only.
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
const HEAT = utilityFixture({
  category_id: HEATING_ID,
  name: "Heat",
  emoji: "🔥",
  unit: "kWh",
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

/** One sheet holding two utilities' rows. */
const HOUSE: Preview = {
  ...preview,
  sheets: [
    sheet("House", [
      line("kWh", { values: { "1": "100.0000", "2": "110.0000" } }),
      line("Power €", { values: { "1": "30.0000", "2": "33.0000" } }),
      line("Heat kWh", { values: { "1": "50.0000", "2": "-1.0000" } }),
      line("Heat €", { values: { "1": "20.0000", "2": "22.0000" } }),
    ]),
  ],
  suggested: { House: null },
};

const choices = (
  utilities: Record<string, UtilityChoice>,
  months: Choices["months"] = {},
): Choices => ({ utilities, months });

test("a utility starts on the sheet the server matched it to; the rest start undecided", () => {
  expect(utilityChoice(preview, EMPTY_CHOICES, POWER.category_id)).toEqual({
    sheet: "Power",
    // Every row starts at "—": the rows' words are never guessed from.
    roles: {},
  });
  expect(utilityChoice(preview, EMPTY_CHOICES, WATER_ID).sheet).toBe(UNDECIDED);
  // Two sheets matching one utility: the first in the workbook wins.
  const twice: Preview = {
    ...preview,
    suggested: { Power: WATER_ID, Water: WATER_ID },
  };
  expect(utilityChoice(twice, EMPTY_CHOICES, WATER_ID).sheet).toBe("Power");
  // A stored choice wins over the match.
  expect(
    utilityChoice(
      preview,
      choices({ [POWER.category_id]: { sheet: NOT_IN_FILE, roles: {} } }),
      POWER.category_id,
    ).sheet,
  ).toBe(NOT_IN_FILE);
});

test("choosing Used on a row resets the previous Used row", () => {
  let c = setRole({ sheet: "Power", roles: {} }, "kWh", "used");
  c = setRole(c, "Bill", "paid");
  expect(c.roles).toEqual({ kWh: "used", Bill: "paid" });
  c = setRole(c, "Bill", "used");
  // One Used and one Paid per utility: Bill takes Used, kWh goes back to "—".
  expect(c.roles).toEqual({ kWh: "none", Bill: "used" });
  c = setRole(c, "kWh", "none");
  expect(c.roles).toEqual({ kWh: "none", Bill: "used" });
});

test("choosing another sheet resets the utility's rows but keeps each sheet's months", () => {
  const c = choices(
    { [POWER.category_id]: { sheet: "Power", roles: { kWh: "used" } } },
    { Power: { 1: 1 } },
  );
  const moved = chooseSheet(c, POWER.category_id, "Water");
  expect(moved.utilities[POWER.category_id]).toEqual({
    sheet: "Water",
    roles: {},
  });
  expect(moved.months).toEqual({ Power: { 1: 1 } });
});

test("turning a sheet resets its months and the rows of every utility on it", () => {
  const c = choices(
    {
      [POWER.category_id]: { sheet: "House", roles: { kWh: "used" } },
      [HEATING_ID]: { sheet: "House", roles: { "Heat kWh": "used" } },
      [WATER_ID]: { sheet: "Water", roles: { m3: "used" } },
    },
    { House: { 1: 1 }, Water: { 1: 1 } },
  );
  expect(turnSheet(c, "House")).toEqual(
    choices(
      {
        // Each keeps its sheet.
        [POWER.category_id]: { sheet: "House", roles: {} },
        [HEATING_ID]: { sheet: "House", roles: {} },
        [WATER_ID]: { sheet: "Water", roles: { m3: "used" } },
      },
      { Water: { 1: 1 } },
    ),
  );
});

test("toCommit sends only cells with values, in the utilities' order", () => {
  const c = choices(
    {
      [POWER.category_id]: {
        sheet: "Power",
        roles: { kWh: "used", Bill: "paid" },
      },
      [WATER_ID]: { sheet: NOT_IN_FILE, roles: {} },
    },
    // B is January, C February, D March; E is skipped.
    { Power: { 1: 1, 2: 2, 3: 3, 4: null } },
  );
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
  // An undecided utility sends nothing either.
  expect(toCommit(preview, EMPTY_CHOICES, [WATER])).toEqual([]);
});

test("toCommit leaves out the Used row of a utility with no unit", () => {
  const c = choices(
    {
      [POWER.category_id]: { sheet: NOT_IN_FILE, roles: {} },
      [WATER_ID]: { sheet: "Water", roles: { m3: "used", Paid: "paid" } },
    },
    { Water: { 1: 1, 2: 2 } },
  );
  expect(toCommit(preview, c, UTILITIES)).toEqual([
    {
      sheet: "Water",
      category_id: WATER_ID,
      consumption: {},
      paid: { "1": "12.0000", "2": "13.0000" },
    },
  ]);
});

test("two utilities on one sheet send two entries naming that sheet, each with its own rows", () => {
  const c = choices(
    {
      [POWER.category_id]: {
        sheet: "House",
        roles: { kWh: "used", "Power €": "paid" },
      },
      [HEATING_ID]: { sheet: "House", roles: { "Heat €": "paid" } },
    },
    { House: { 1: 1, 2: 2 } },
  );
  expect(toCommit(HOUSE, c, [POWER, HEAT])).toEqual([
    {
      sheet: "House",
      category_id: POWER.category_id,
      consumption: { "1": "100.0000", "2": "110.0000" },
      paid: { "1": "30.0000", "2": "33.0000" },
    },
    {
      sheet: "House",
      category_id: HEATING_ID,
      consumption: {},
      paid: { "1": "20.0000", "2": "22.0000" },
    },
  ]);
});

test("problems flags a negative Used, a future month, a Used row with no unit and a utility with no row, each in its utility", () => {
  const today = new Date(2026, 1, 10); // February 2026
  const c = choices(
    {
      [POWER.category_id]: {
        sheet: "Power",
        roles: { kWh: "used", Bill: "paid" },
      },
      [WATER_ID]: { sheet: "Water", roles: { m3: "used" } },
    },
    // D (Bill's 58.00) falls in March: still to come.
    { Power: { 1: 1, 2: 2, 3: 3 }, Water: { 1: 1, 2: 2 } },
  );
  expect(problems(preview, c, UTILITIES, 2026, today)).toEqual([
    {
      categoryId: POWER.category_id,
      kind: "future",
      tone: "danger",
      months: [3],
    },
    { categoryId: WATER_ID, kind: "noUnit", tone: "warning" },
    { categoryId: WATER_ID, kind: "negative", tone: "danger", cells: ["B"] },
  ]);
  // Last year: no month is still to come.
  expect(
    problems(preview, c, UTILITIES, 2025, today).some(
      (p) => p.kind === "future",
    ),
  ).toBe(false);

  const noRow = choices({ [WATER_ID]: { sheet: NOT_IN_FILE, roles: {} } });
  expect(problems(preview, noRow, UTILITIES, 2026, today)).toEqual([
    { categoryId: POWER.category_id, kind: "noRow", tone: "warning" },
  ]);

  // Undecided or Not in this file raises nothing.
  expect(
    problems(
      preview,
      choices({ [POWER.category_id]: { sheet: NOT_IN_FILE, roles: {} } }),
      UTILITIES,
      2026,
      today,
    ),
  ).toEqual([]);
});

test("a negative cell in a skipped column, or an empty future cell, raises nothing", () => {
  const today = new Date(2026, 0, 15); // January 2026
  const c = choices(
    {
      [POWER.category_id]: { sheet: NOT_IN_FILE, roles: {} },
      [WATER_ID]: { sheet: "Water", roles: { m3: "used", Paid: "paid" } },
    },
    // B (the -4) skipped; C holds 9 and 13 in February, still to come.
    { Water: { 1: null, 2: 2 } },
  );
  expect(
    problems(preview, c, [POWER, { ...WATER, unit: "m³" }], 2026, today),
  ).toEqual([
    { categoryId: WATER_ID, kind: "future", tone: "danger", months: [2] },
  ]);
});

test("on a shared sheet, a negative is only the Used row's utility's, a row used twice warns both, and a month set twice shows in both", () => {
  const today = new Date(2026, 9, 1);
  const c = choices(
    {
      [POWER.category_id]: {
        sheet: "House",
        roles: { kWh: "used", "Heat €": "paid" },
      },
      [HEATING_ID]: {
        sheet: "House",
        roles: { "Heat kWh": "used", "Heat €": "paid" },
      },
    },
    { House: { 1: 1, 2: 1 } },
  );
  expect(problems(HOUSE, c, [POWER, HEAT], 2026, today)).toEqual([
    {
      categoryId: POWER.category_id,
      kind: "sameRow",
      tone: "warning",
      row: "Heat €",
      others: [HEATING_ID],
    },
    {
      categoryId: POWER.category_id,
      kind: "duplicate",
      tone: "danger",
      sheet: "House",
      month: 1,
    },
    {
      categoryId: HEATING_ID,
      kind: "negative",
      tone: "danger",
      cells: ["C"],
    },
    {
      categoryId: HEATING_ID,
      kind: "sameRow",
      tone: "warning",
      row: "Heat €",
      others: [POWER.category_id],
    },
    {
      categoryId: HEATING_ID,
      kind: "duplicate",
      tone: "danger",
      sheet: "House",
      month: 1,
    },
  ]);
});

test("gate: every utility decided, one with a sheet, each with a row, its months and no danger", () => {
  const today = new Date(2026, 9, 1);
  const check = (c: Choices, p = preview) =>
    gate(p, c, UTILITIES, problems(p, c, UTILITIES, 2026, today));

  // Power is matched but has no row; Water is undecided.
  expect(check(EMPTY_CHOICES)).toEqual({
    pending: [POWER.category_id, WATER_ID],
    anySheet: true,
  });
  // Power has a row whose columns still want a month.
  const rows = choices({
    [POWER.category_id]: { sheet: "Power", roles: { kWh: "used" } },
    [WATER_ID]: { sheet: NOT_IN_FILE, roles: {} },
  });
  expect(check(rows).pending).toEqual([POWER.category_id]);
  expect(check({ ...rows, months: { Power: { 1: 1, 2: 2 } } })).toEqual({
    pending: [],
    anySheet: true,
  });
  // Nothing in this file: every utility is decided, none has a sheet.
  expect(
    check(
      choices({
        [POWER.category_id]: { sheet: NOT_IN_FILE, roles: {} },
        [WATER_ID]: { sheet: NOT_IN_FILE, roles: {} },
      }),
    ),
  ).toEqual({ pending: [], anySheet: false });
});
