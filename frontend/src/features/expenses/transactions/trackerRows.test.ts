import { CATEGORIES, txn } from "../fixtures";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";
import { trackerFacts } from "./trackerRows";

const categories = [...CATEGORIES, ...TRACKER_CATEGORIES];
const pottery = tracker({ id: "tr-pottery", income_counted_in: "c-salary" });
const cabin = tracker({
  id: "tr-cabin",
  account_ids: [],
  spending_counted_in: null,
});
const inCategory = (category_id: string, amount: string) =>
  txn({ category_id, classification: "categorised", amount });

test("an entry is not counted when its category's side has no household category", () => {
  // Income side counts under Salary; Cabin build's spending side is off.
  expect(
    trackerFacts(inCategory("c-sales", "50"), categories, [pottery, cabin]),
  ).toMatchObject({ notCounted: false, countsUnder: { id: "c-salary" } });
  expect(
    trackerFacts(inCategory("c-timber", "-50"), categories, [pottery, cabin]),
  ).toEqual({ notCounted: true, countsUnder: undefined });
});

test("a household category says nothing about trackers", () => {
  expect(
    trackerFacts(inCategory("c-food", "-5"), categories, [pottery]),
  ).toEqual({ notCounted: false });
});

test("an uncategorised entry on a tracker's own account names the tracker", () => {
  const row = txn({ account_id: "a-pottery" });
  expect(trackerFacts(row, categories, [pottery]).uncategorisedIn?.id).toBe(
    "tr-pottery",
  );
  expect(trackerFacts(txn(), categories, [pottery]).uncategorisedIn).toBe(
    undefined,
  );
});
