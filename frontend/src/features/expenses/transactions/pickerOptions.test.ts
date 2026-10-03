import { CATEGORIES } from "../fixtures";
import {
  buildOptions,
  filterOptions,
  outcomeOf,
  shortcutOption,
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
