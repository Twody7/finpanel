import { txn } from "../fixtures";
import { applyOutcome, applySnapshot } from "./useTriageActions";

const unsorted = txn({
  id: "t1",
  description: "To savings",
  amount: "-100.0000",
  shortlist: ["c-health"],
  possible_transfer: {
    id: "t9",
    account_name: "Savings",
    amount: "100.0000",
    currency: "EUR",
    effective_date: "2026-09-02",
  },
});
const snapshot = {
  id: "t1",
  classification: null,
  category_id: null,
  triage_source: null,
  rule_id: null,
  suggested_rule_id: "r2",
  transfer_peer_id: null,
};

test("undo puts the row back as it was on screen: suggestions and the possible transfer too", () => {
  const picked = applyOutcome(unsorted, { kind: "transfer", peer_id: "t9" });
  expect(picked.possible_transfer).toBeNull();
  expect(picked.shortlist).toEqual([]);
  const back = applySnapshot(picked, snapshot, [], unsorted);
  expect(back.classification).toBeNull();
  expect(back.transfer_peer).toBeNull();
  expect(back.possible_transfer).toEqual(unsorted.possible_transfer);
  expect(back.shortlist).toEqual(["c-health"]);
});

test("without the row as it was, the rules list fills in what it can", () => {
  const picked = applyOutcome(unsorted, {
    kind: "category",
    category_id: "c-food",
  });
  const rule = { id: "r2", pattern: "savings", category_ids: ["c-child"] };
  const back = applySnapshot(picked, snapshot, [rule as never]);
  expect(back.shortlist).toEqual(["c-child"]);
});
