import type { TFunction } from "i18next";
import type { Category } from "@/features/categories/useCategories";
import { tracker } from "@/features/trackers/fixtures";
import type { Txn } from "../api";
import { CATEGORIES, txn } from "../fixtures";
import {
  buildOptions,
  filterOptions,
  landingOption,
  optionsForRow,
  outcomeOf,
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

  test("a row with an outcome offers No category first, never as its current one", () => {
    for (const row of [
      { classification: "categorised" as const, category_id: "c-food" },
      { classification: "transfer" as const },
      { classification: "excluded" as const },
    ]) {
      const opts = of(row);
      expect(opts[0]).toEqual({
        kind: "none",
        key: "none",
        label: "expenses.picker.noCategory",
      });
      expect(opts.filter((o) => o.kind === "none")).toHaveLength(1);
    }
  });

  test("a row to categorise, or one held to a tracker's categories, has no No category", () => {
    expect(of({}).some((o) => o.kind === "none")).toBe(false);
    const held = optionsForRow({
      row: txn({ classification: "categorised", category_id: "c-food" }),
      categories: CATEGORIES,
      locale: "pt-PT",
      t,
      categoriesOnly: true,
    });
    expect(held.some((o) => o.kind === "none")).toBe(false);
  });

  test("No category is no category: typing a filter leaves it out", () => {
    const opts = of({ classification: "categorised", category_id: "c-food" });
    expect(filterOptions(opts, "").map((o) => o.kind)[0]).toBe("none");
    expect(filterOptions(opts, "no").some((o) => o.kind === "none")).toBe(
      false,
    );
    expect(filterOptions(opts, "cat").some((o) => o.kind === "none")).toBe(
      false,
    );
  });

  test("a list opens on the first outcome to choose, never on No category", () => {
    const opts = of({ classification: "categorised", category_id: "c-food" });
    expect(opts[landingOption(opts)]).toMatchObject({ key: "c:c-rent" });
  });
});

describe("tracker groups", () => {
  const cat = (
    id: string,
    name: string,
    tracker_id: string | null,
    sort_order: number,
    kind: "expense" | "income" = "expense",
  ): Category => ({
    id,
    name,
    emoji: "🧱",
    kind,
    is_utility: false,
    unit: null,
    sort_order,
    archived_at: null,
    tracker_id,
    in_use: false,
  });
  const trackers = [
    tracker({ id: "tr-cabin", name: "Cabin build", sort_order: 1 }),
    tracker({ id: "tr-pottery", name: "Pottery stall", sort_order: 0 }),
    tracker({
      id: "tr-old",
      name: "Old project",
      sort_order: 2,
      archived_at: "2026-01-01T00:00:00Z",
    }),
  ];
  const categories = [
    cat("h-food", "Food", null, 0),
    cat("c-timber", "Timber", "tr-cabin", 0),
    cat("c-clay", "Clay", "tr-pottery", 1),
    cat("c-sales", "Sales", "tr-pottery", 0, "income"),
    cat("c-old", "Leftovers", "tr-old", 0),
  ];
  const run = (cats = categories, amount = "-5") =>
    buildOptions({
      categories: cats,
      trackers,
      amount,
      shortlist: [],
      possibleTransfer: null,
      labels,
    });

  test("household first, then each active tracker by its order, then transfer and exclude", () => {
    // Money out: within Pottery stall, Clay (an expense) comes before Sales.
    expect(run().map((o) => o.label)).toEqual([
      "Food",
      "Clay",
      "Sales",
      "Timber",
      "Internal transfer",
      "Exclude",
    ]);
  });

  test("within a tracker, categories fitting the money's direction come first, each side in its order", () => {
    const pottery = [
      cat("c-sales", "Sales", "tr-pottery", 0, "income"),
      cat("c-workshops", "Workshops", "tr-pottery", 1, "income"),
      cat("c-clay", "Clay", "tr-pottery", 2),
      cat("c-kiln", "Kiln", "tr-pottery", 3),
    ];
    const out = run(pottery, "-25");
    expect(out.map((o) => o.label)).toEqual([
      "Clay",
      "Kiln",
      "Sales",
      "Workshops",
      "Internal transfer",
      "Exclude",
    ]);
    // The first option, where the list lands, isn't a reversal of income.
    expect(out[0]).not.toHaveProperty("against");
    expect(out.find((o) => o.label === "Sales")).toMatchObject({
      against: "reversal",
    });
    expect(run(pottery, "62.14").map((o) => o.label)).toEqual([
      "Sales",
      "Workshops",
      "Clay",
      "Kiln",
      "Internal transfer",
      "Exclude",
    ]);
  });

  test("a tracker's options carry its name; an archived tracker's are not offered", () => {
    const opts = run();
    expect(opts.find((o) => o.label === "Timber")).toMatchObject({
      group: "tracker",
      trackerId: "tr-cabin",
      trackerName: "Cabin build",
    });
    expect(opts.map((o) => o.label)).not.toContain("Leftovers");
  });

  test("typing a tracker's name finds its categories, keeping each group together", () => {
    const opts = run();
    expect(filterOptions(opts, "cabin").map((o) => o.label)).toEqual([
      "Timber",
    ]);
    expect(filterOptions(opts, "pottery").map((o) => o.label)).toEqual([
      "Clay",
      "Sales",
    ]);
    expect(filterOptions(opts, "tim").map((o) => o.label)).toEqual(["Timber"]);
  });

  test("a rule's suggestion in a tracker still sits in the shortlist, named", () => {
    const opts = buildOptions({
      categories,
      trackers,
      amount: "-5",
      shortlist: ["c-timber"],
      possibleTransfer: null,
      labels,
    });
    expect(opts[0]).toMatchObject({
      label: "Timber",
      group: "shortlist",
      trackerName: "Cabin build",
    });
    expect(opts.filter((o) => o.label === "Timber")).toHaveLength(1);
  });
});

test("categories only: no possible transfer, Internal transfer or Exclude", () => {
  const opts = buildOptions({
    categories: CATEGORIES,
    amount: "-500",
    shortlist: ["c-health"],
    possibleTransfer: { id: "peer", label: "Possible transfer" },
    labels,
    categoriesOnly: true,
  });
  expect(opts.every((o) => o.kind === "category")).toBe(true);
  expect(opts[0]).toMatchObject({ categoryId: "c-health", group: "shortlist" });
});
