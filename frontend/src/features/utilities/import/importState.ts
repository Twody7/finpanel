import {
  columnDuplicates,
  monthFor,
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
/** A sheet's choices: its utility (a category id, "skip", or "" while still to choose), its
 *  rows' roles by label, and the month each column holds (null is Skip). */
export type SheetChoice = {
  categoryId: string;
  roles: Record<string, Role>;
  monthOverrides: Record<number, number | null>;
};
export type Choices = Record<string, SheetChoice>;

export const SKIP_SHEET = "skip";

const EMPTY: SheetChoice = { categoryId: "", roles: {}, monthOverrides: {} };
export const sheetChoice = (c: Choices, sheet: string): SheetChoice =>
  c[sheet] ?? EMPTY;

/** A sheet named like a utility starts on it (the server's `suggested`); every row on "—". */
export const initialSheetChoice = (p: Preview, sheet: string): SheetChoice => ({
  categoryId: p.suggested[sheet] ?? "",
  roles: {},
  monthOverrides: {},
});

export const initialChoices = (p: Preview): Choices =>
  Object.fromEntries(
    p.sheets.map((s) => [s.name, initialSheetChoice(p, s.name)]),
  );

export const roleOf = (choice: SheetChoice, label: string): Role =>
  choice.roles[label] ?? "none";

/** A row is brought in once it has a role: the grid asks months only for those. */
export const rowIncluded =
  (choice: SheetChoice): LineIncluded =>
  (label) =>
    roleOf(choice, label) !== "none";

/** One Used and one Paid per sheet: giving a row a role takes it from the row that had it. */
export function setRole(
  choice: SheetChoice,
  label: string,
  role: Role,
): SheetChoice {
  const roles: Record<string, Role> = {};
  for (const [other, r] of Object.entries(choice.roles))
    roles[other] = role !== "none" && r === role ? "none" : r;
  roles[label] = role;
  return { ...choice, roles };
}

/** The label of the row holding `role`, if any. */
export const rowWith = (choice: SheetChoice, role: Exclude<Role, "none">) =>
  Object.entries(choice.roles).find(([, r]) => r === role)?.[0];

/** Sheets the person hasn't skipped (one still on "Choose…" counts: it is still to decide). */
export const activeSheets = (p: Preview, c: Choices) =>
  p.sheets.filter((s) => sheetChoice(c, s.name).categoryId !== SKIP_SHEET);

/** A row's cells by the month their column holds: only cells with a value, never a skipped column. */
function byMonth(s: Sheet, choice: SheetChoice, label: string | undefined) {
  const out: Record<string, string> = {};
  if (label === undefined) return out;
  for (const l of s.lines) {
    if (l.label !== label) continue;
    for (const [index, value] of Object.entries(l.values)) {
      const month = monthFor(choice, Number(index));
      // Two columns in one month are refused before (a danger alert), never summed.
      if (month === null || String(month) in out) continue;
      out[String(month)] = value;
    }
  }
  return out;
}

/**
 * What the commit sends: per sheet with a utility, month number → value, for cells with a
 * value only. An empty cell is absent (it leaves the stored value alone), never null. A
 * utility with no unit takes no Used (its alert says so). A sheet with nothing to write is
 * left out.
 */
export function toCommit(
  p: Preview,
  c: Choices,
  utilities: Pick<UtilityOut, "category_id" | "unit">[],
): ImportIn["sheets"] {
  return activeSheets(p, c).flatMap((s) => {
    const choice = sheetChoice(c, s.name);
    if (!choice.categoryId) return [];
    const unit =
      utilities.find((u) => u.category_id === choice.categoryId)?.unit ?? null;
    const consumption =
      unit === null ? {} : byMonth(s, choice, rowWith(choice, "used"));
    const paid = byMonth(s, choice, rowWith(choice, "paid"));
    if (!Object.keys(consumption).length && !Object.keys(paid).length)
      return [];
    return [
      { sheet: s.name, category_id: choice.categoryId, consumption, paid },
    ];
  });
}

/** One alert of the Sheets step (UX §9.3), in the section of `sheet`. */
export type Problem = { sheet: string } & (
  | { kind: "noRow"; tone: "warning" }
  | { kind: "twice"; tone: "danger"; categoryId: string; other: string }
  | { kind: "noUnit"; tone: "warning"; categoryId: string }
  | { kind: "negative"; tone: "danger"; cells: string[] }
  | { kind: "future"; tone: "danger"; months: number[] }
  | { kind: "duplicate"; tone: "danger"; month: number }
);

/**
 * The alerts the Sheets step shows, one entry per alert, in each sheet's order: a sheet with
 * no row chosen, a utility chosen for two sheets, a Used row for a utility with no unit,
 * Used values below 0 in a column not skipped, a value in a month still to come (this year
 * only; an empty cell raises nothing), and two columns given one month.
 */
export function problems(
  p: Preview,
  c: Choices,
  utilities: Pick<UtilityOut, "category_id" | "unit">[],
  year: number,
  today: Date,
): Problem[] {
  const sheets = activeSheets(p, c);
  const lastMonth =
    year === today.getFullYear()
      ? today.getMonth() + 1
      : year > today.getFullYear()
        ? 0
        : 12;
  return sheets.flatMap((s) => {
    const choice = sheetChoice(c, s.name);
    const out: Problem[] = [];
    const used = rowWith(choice, "used");
    const paid = rowWith(choice, "paid");
    if (used === undefined && paid === undefined)
      out.push({ sheet: s.name, kind: "noRow", tone: "warning" });
    if (choice.categoryId) {
      const other = sheets.find(
        (o) =>
          o.name !== s.name &&
          sheetChoice(c, o.name).categoryId === choice.categoryId,
      );
      if (other)
        out.push({
          sheet: s.name,
          kind: "twice",
          tone: "danger",
          categoryId: choice.categoryId,
          other: other.name,
        });
      const utility = utilities.find(
        (u) => u.category_id === choice.categoryId,
      );
      if (used !== undefined && utility && utility.unit === null)
        out.push({
          sheet: s.name,
          kind: "noUnit",
          tone: "warning",
          categoryId: choice.categoryId,
        });
    }
    const skipped = (index: number) =>
      index in choice.monthOverrides && choice.monthOverrides[index] === null;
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
        sheet: s.name,
        kind: "negative",
        tone: "danger",
        cells: negative,
      });
    const future = new Set<number>();
    for (const l of s.lines) {
      if (roleOf(choice, l.label) === "none") continue;
      for (const index of Object.keys(l.values)) {
        const month = monthFor(choice, Number(index));
        if (month !== null && month > lastMonth) future.add(month);
      }
    }
    if (future.size)
      out.push({
        sheet: s.name,
        kind: "future",
        tone: "danger",
        months: [...future].sort((a, b) => a - b),
      });
    for (const month of columnDuplicates(s, choice))
      out.push({ sheet: s.name, kind: "duplicate", tone: "danger", month });
    return out;
  });
}
