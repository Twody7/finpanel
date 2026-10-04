import type { TFunction } from "i18next";
import type { Txn } from "../api";
import { CATEGORIES, txn } from "../fixtures";
import {
  buildOptions,
  filterOptions,
  optionsForRow,
  outcomeOf,
  shortcutOption,
  type PickerOption,
} from "./pickerOptions";

const labels = { transfer: "Internal transfer", exclude: "Exclude" };
const build = (
  amount: string,
  shortlist: string[] = [],
  possibleTransfer: { id: string; label: string } | null = null,
) =>
  buildOptions({
    categories: CATEGORIES,
    amount,
    shortlist,
    possibleTransfer,
    labels,
  });

test("orders shortlist, matching kind, other kind, then the two special outcomes", () => {
  const keys = build("-12.40", ["c-child", "c-health"]).map((o) => o.label);
  expect(keys).toEqual([
    "Child health",
    "Health",
    "Food",
    "Rent",
    "Salary",
    "Internal transfer",
    "Exclude",
  ]);
});

test("money in puts income categories first and never offers archived ones", () => {
  const keys = build("2950.00").map((o) => o.label);
  expect(keys.slice(0, 2)).toEqual(["Salary", "Food"]);
  expect(keys).not.toContain("Old");
});

test("a possible transfer is the first option", () => {
  const opts = build("-500", [], {
    id: "peer",
    label: "Possible transfer: Revolut +500,00 €",
  });
  expect(opts[0]).toMatchObject({ kind: "possible_transfer", peerId: "peer" });
  expect(outcomeOf(opts[0]!)).toEqual({ kind: "transfer", peer_id: "peer" });
});

test("shortlist entries get number shortcuts", () => {
  const opts = build("-1", ["c-health", "c-child"]);
  expect(shortcutOption(opts, 2)).toMatchObject({ categoryId: "c-child" });
  expect(shortcutOption(opts, 3)).toBeNull();
});

test("filtering ranks prefix matches before substring matches and ignores accents", () => {
  const opts = build("-1");
  expect(filterOptions(opts, "he").map((o) => o.label)).toEqual([
    "Health",
    "Child health",
  ]);
  expect(filterOptions(opts, "tra").map((o) => o.label)).toEqual([
    "Internal transfer",
  ]);
  expect(filterOptions(opts, "EXC").map((o) => o.label)).toEqual(["Exclude"]);
  expect(filterOptions(opts, "")).toHaveLength(opts.length);
});

test("outcomes", () => {
  const opts = build("-1");
  expect(outcomeOf(opts[0]!)).toEqual({
    kind: "category",
    category_id: "c-food",
  });
  expect(outcomeOf(opts.at(-2)!)).toEqual({ kind: "transfer" });
  expect(outcomeOf(opts.at(-1)!)).toEqual({ kind: "excluded" });
});

describe("optionsForRow", () => {
  const t = ((key: string) => key) as unknown as TFunction;
  const of = (o: Partial<Txn>) =>
    optionsForRow({ row: txn(o), categories: CATEGORIES, locale: "pt-PT", t });

  test("marks the row's current outcome, and only that one", () => {
    const food = of({ classification: "categorised", category_id: "c-food" });
    expect(food.filter((o) => o.current).map((o) => o.key)).toEqual([
      "c:c-food",
    ]);
    const transfer = of({ classification: "transfer" });
    expect(transfer.filter((o) => o.current).map((o) => o.key)).toEqual([
      "transfer",
    ]);
    const excluded = of({ classification: "excluded" });
    expect(excluded.filter((o) => o.current).map((o) => o.key)).toEqual([
      "excluded",
    ]);
    expect(of({}).some((o) => o.current)).toBe(false);
  });

  test("a category against the money's direction says what it will mean", () => {
    const inflow = of({ amount: "25.0000" });
    const byLabel = (opts: PickerOption[], label: string) =>
      opts.find((o) => o.label === label);
    expect(byLabel(inflow, "Food")).toMatchObject({ against: "refund" });
    expect(byLabel(inflow, "Salary")).not.toHaveProperty("against");
    const outflow = of({ amount: "-25.0000", shortlist: ["c-salary"] });
    // Wherever it sits, a shortlist included.
    expect(byLabel(outflow, "Salary")).toMatchObject({ against: "reversal" });
    expect(byLabel(outflow, "Food")).not.toHaveProperty("against");
  });
});
