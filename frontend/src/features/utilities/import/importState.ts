import {
  columnDuplicates,
  monthFor,
  unsetColumns,
  type ColumnChoice,
  type LineIncluded,
} from "@/features/expenses/import/wizardState";
import { sign } from "@/shared/decimal";
import type { components } from "@/shared/api/schema";
import type { UtilityOut } from "../api";

type S = components["schemas"];
export type Preview = S["UtilityImportPreviewOut"];
export type ImportIn = S["UtilityImportIn"];
export type ImportOut = S["UtilityImportOut"];
export type ImportChange = S["UtilityImportChangeOut"];
type Sheet = Preview["sheets"][number];

/** What a row of the sheet holds: nothing to bring in, the month's Used, or its Paid. */
export type Role = "none" | "used" | "paid";

/** A utility's sheet while it is still to choose ("Choose a sheet"). */
export const UNDECIDED = "";
/** A utility the file doesn't hold ("Not in this file"). `:` can't be in an Excel sheet name,
 *  and a CSV's one grid is named "CSV". */
export const NOT_IN_FILE = ":none";

/** A utility's choices: the sheet holding it (a sheet name, UNDECIDED or NOT_IN_FILE) and its
 *  rows' roles in that sheet, by label. */
export type UtilityChoice = { sheet: string; roles: Record<string, Role> };

/** A column's month (null is Skip), by column index. */
export type Months = Record<number, number | null>;

export type Choices = {
  /** By category id. Absent means "not touched yet": the default comes from `suggested`. */
  utilities: Record<string, UtilityChoice>;
  /** By sheet name: the month each column holds. Shared by every utility on the sheet. */
  months: Record<string, Months>;
};

export const EMPTY_CHOICES: Choices = { utilities: {}, months: {} };

/** The sheet the server matched to a utility by its whole name (the first, if two did), else
 *  still to choose. Nothing else is guessed: no words, in any language. */
export const defaultSheet = (p: Preview, categoryId: string): string =>
  p.sheets.find((s) => p.suggested[s.name] === categoryId)?.name ?? UNDECIDED;

/** A utility's choice: the stored one, else its default (so a utility that arrives after the
 *  preview still gets its match). A sheet the file no longer holds is still to choose. */
export function utilityChoice(
  p: Preview,
  c: Choices,
  categoryId: string,
): UtilityChoice {
  const stored = c.utilities[categoryId];
  if (!stored) return { sheet: defaultSheet(p, categoryId), roles: {} };
  if (
    stored.sheet !== NOT_IN_FILE &&
    !p.sheets.some((s) => s.name === stored.sheet)
  )
    return { sheet: UNDECIDED, roles: {} };
  return stored;
}

/** The sheet a utility comes from, if it has one (not undecided, not Not in this file). */
export const sheetOf = (p: Preview, choice: UtilityChoice): Sheet | undefined =>
  p.sheets.find((s) => s.name === choice.sheet);

/** What the grid reads of a sheet: the month each column holds. */
export const columnChoice = (c: Choices, sheet: string): ColumnChoice => ({
  monthOverrides: c.months[sheet] ?? {},
});

/** Choosing a sheet starts the utility's rows again (they were the old sheet's labels); each
 *  sheet keeps its months, so going back to one finds them. */
export const chooseSheet = (
  c: Choices,
  categoryId: string,
  sheet: string,
): Choices => ({
  ...c,
  utilities: { ...c.utilities, [categoryId]: { sheet, roles: {} } },
});

/** A turned sheet has new rows and columns: its months and the rows of every utility on it
 *  start again. Each keeps its sheet. */
export function turnSheet(c: Choices, turned: string): Choices {
  const months = { ...c.months };
  delete months[turned];
  return {
    months,
    utilities: Object.fromEntries(
      Object.entries(c.utilities).map(([id, u]) => [
        id,
        u.sheet === turned ? { ...u, roles: {} } : u,
      ]),
    ),
  };
}

export const roleOf = (choice: UtilityChoice, label: string): Role =>
  choice.roles[label] ?? "none";

/** A row is brought in once it has a role: the grid asks months only for those. */
export const rowIncluded =
  (choice: UtilityChoice): LineIncluded =>
  (label) =>
    roleOf(choice, label) !== "none";

/** One Used and one Paid per utility: giving a row a role takes it from the row that had it. */
export function setRole(
  choice: UtilityChoice,
  label: string,
  role: Role,
): UtilityChoice {
  const roles: Record<string, Role> = {};
  for (const [other, r] of Object.entries(choice.roles))
    roles[other] = role !== "none" && r === role ? "none" : r;
  roles[label] = role;
  return { ...choice, roles };
}

/** The label of the row holding `role`, if any. */
export const rowWith = (choice: UtilityChoice, role: Exclude<Role, "none">) =>
  Object.entries(choice.roles).find(([, r]) => r === role)?.[0];

type Utility = Pick<UtilityOut, "category_id" | "unit">;

/** A row's cells by the month their column holds: only cells with a value, never a skipped column. */
function byMonth(s: Sheet, columns: ColumnChoice, label: string | undefined) {
  const out: Record<string, string> = {};
  if (label === undefined) return out;
  for (const l of s.lines) {
    if (l.label !== label) continue;
    for (const [index, value] of Object.entries(l.values)) {
      const month = monthFor(columns, Number(index));
      // Two columns in one month are refused before (a danger alert), never summed.
      if (month === null || String(month) in out) continue;
      out[String(month)] = value;
    }
  }
  return out;
}

/**
 * What the commit sends, in the utilities' order: per utility with a sheet, month number →
 * value, for cells with a value only. An empty cell is absent (it leaves the stored value
 * alone), never null. A utility with no unit takes no Used (its alert says so). A utility with
 * nothing to write is left out. Two utilities may name one sheet.
 */
export function toCommit(
  p: Preview,
  c: Choices,
  utilities: Utility[],
): ImportIn["sheets"] {
  return utilities.flatMap((u) => {
    const choice = utilityChoice(p, c, u.category_id);
    const s = sheetOf(p, choice);
    if (!s) return [];
    const columns = columnChoice(c, s.name);
    const consumption =
      u.unit === null ? {} : byMonth(s, columns, rowWith(choice, "used"));
    const paid = byMonth(s, columns, rowWith(choice, "paid"));
    if (!Object.keys(consumption).length && !Object.keys(paid).length)
      return [];
    return [{ sheet: s.name, category_id: u.category_id, consumption, paid }];
  });
}

/** One alert of the Sheets step, in the group of the utility `categoryId`. */
export type Problem = { categoryId: string } & (
  | { kind: "noRow"; tone: "warning" }
  | { kind: "noUnit"; tone: "warning" }
  | { kind: "negative"; tone: "danger"; cells: string[] }
  | { kind: "future"; tone: "danger"; months: number[] }
  /** A row this utility uses that `others` (category ids, on the same sheet) use too. */
  | { kind: "sameRow"; tone: "warning"; row: string; others: string[] }
  /** The sheet's: shown in every group on it. */
  | { kind: "duplicate"; tone: "danger"; sheet: string; month: number }
);

/**
 * The alerts the Sheets step shows, in the utilities' order and, within one, in this order: no
 * row chosen, a Used row for a utility with no unit, its Used values below 0 in a column not
 * skipped, a value of its rows in a month still to come (this year only; an empty cell raises
 * nothing), a row another utility on the sheet uses too, and two columns given one month.
 * A utility with no sheet raises nothing.
 */
export function problems(
  p: Preview,
  c: Choices,
  utilities: Utility[],
  year: number,
  today: Date,
): Problem[] {
  const lastMonth =
    year === today.getFullYear()
      ? today.getMonth() + 1
      : year > today.getFullYear()
        ? 0
        : 12;
  const chosen = utilities.flatMap((u) => {
    const choice = utilityChoice(p, c, u.category_id);
    const s = sheetOf(p, choice);
    return s ? [{ utility: u, choice, s }] : [];
  });
  return chosen.flatMap(({ utility, choice, s }) => {
    const categoryId = utility.category_id;
    const columns = columnChoice(c, s.name);
    const out: Problem[] = [];
    const used = rowWith(choice, "used");
    const paid = rowWith(choice, "paid");
    if (used === undefined && paid === undefined)
      out.push({ categoryId, kind: "noRow", tone: "warning" });
    if (used !== undefined && utility.unit === null)
      out.push({ categoryId, kind: "noUnit", tone: "warning" });
    const skipped = (index: number) =>
      index in columns.monthOverrides && columns.monthOverrides[index] === null;
    const negative = s.headers
      .filter((h) =>
        s.lines.some(
          (l) =>
            l.label === used &&
            !skipped(h.index) &&
            String(h.index) in l.values &&
            sign(l.values[String(h.index)]!) < 0,
        ),
      )
      .map((h) => h.text);
    if (negative.length)
      out.push({
        categoryId,
        kind: "negative",
        tone: "danger",
        cells: negative,
      });
    const future = new Set<number>();
    for (const l of s.lines) {
      if (roleOf(choice, l.label) === "none") continue;
      for (const index of Object.keys(l.values)) {
        const month = monthFor(columns, Number(index));
        if (month !== null && month > lastMonth) future.add(month);
      }
    }
    if (future.size)
      out.push({
        categoryId,
        kind: "future",
        tone: "danger",
        months: [...future].sort((a, b) => a - b),
      });
    const neighbours = chosen.filter(
      (o) => o.s.name === s.name && o.utility.category_id !== categoryId,
    );
    for (const [row, role] of Object.entries(choice.roles)) {
      if (role === "none") continue;
      const others = neighbours
        .filter((o) => roleOf(o.choice, row) !== "none")
        .map((o) => o.utility.category_id);
      if (others.length)
        out.push({ categoryId, kind: "sameRow", tone: "warning", row, others });
    }
    for (const month of columnDuplicates(s, columns))
      out.push({
        categoryId,
        kind: "duplicate",
        tone: "danger",
        sheet: s.name,
        month,
      });
    return out;
  });
}

/**
 * Whether the Sheets step can go on: `pending` lists, in order, the utilities still to finish
 * (undecided, a sheet with no row, a column of its rows with no month, or a danger alert);
 * `anySheet` says at least one utility comes from a sheet. Next needs none pending and one
 * sheet. Warnings other than "no row" never hold it.
 */
export function gate(
  p: Preview,
  c: Choices,
  utilities: Utility[],
  found: Problem[],
): { pending: string[]; anySheet: boolean } {
  let anySheet = false;
  const pending = utilities
    .filter((u) => {
      const choice = utilityChoice(p, c, u.category_id);
      if (choice.sheet === UNDECIDED) return true;
      const s = sheetOf(p, choice);
      if (!s) return false;
      anySheet = true;
      return (
        unsetColumns(s, columnChoice(c, s.name), rowIncluded(choice)).length >
          0 ||
        found.some(
          (f) =>
            f.categoryId === u.category_id &&
            (f.tone === "danger" || f.kind === "noRow"),
        )
      );
    })
    .map((u) => u.category_id);
  return { pending, anySheet };
}
