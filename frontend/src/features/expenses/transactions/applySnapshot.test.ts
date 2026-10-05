import { txn } from "../fixtures";
import { applyOutcome, applySnapshot } from "./useTriageActions";

const unsorted = txn({
  id: "t1",
  description: "To savings",
  amount: "-100.0000",
  shortlist: ["c-health"],
  suggested_rule: { id: "r2", pattern: "savings" },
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

test("the server's record wins over a stale screen: a rule it restores comes back", () => {
  // On screen the row looked hand-picked, though the server had it as the rule's.
  const stale = txn({
    id: "t1",
    classification: "categorised",
    category_id: "c-child",
    triage_source: "manual",
    rule: null,
  });
  const cleared = applyOutcome(stale, null);
  const rule = {
    id: "r2",
    pattern: "corner grocer",
    category_ids: ["c-food", "c-child"],
  };
  const back = applySnapshot(
    cleared,
    {
      id: "t1",
      classification: "categorised",
      category_id: "c-child",
      triage_source: "rule",
      rule_id: "r2",
      suggested_rule_id: "r2",
      transfer_peer_id: null,
    },
    [rule as never],
    stale,
  );
  expect(back.triage_source).toBe("rule");
  expect(back.rule).toEqual({ id: "r2", pattern: "corner grocer" });
  // Picked from the rule's options: the rest stay on top.
  expect(back.suggested_rule).toEqual({ id: "r2", pattern: "corner grocer" });
  expect(back.shortlist).toEqual(["c-food", "c-child"]);
});

test("a pick among a rule's options keeps the rule, and its options on top", () => {
  const row = txn({
    id: "t1",
    shortlist: ["c-food", "c-child"],
    suggested_rule: { id: "r2", pattern: "corner grocer" },
  });
  const picked = applyOutcome(row, {
    kind: "category",
    category_id: "c-child",
  });
  expect(picked.triage_source).toBe("rule");
  expect(picked.rule).toEqual({ id: "r2", pattern: "corner grocer" });
  expect(picked.shortlist).toEqual(["c-food", "c-child"]);
  expect(picked.suggested_rule).toEqual({ id: "r2", pattern: "corner grocer" });
  // Outside the options: the person's own choice, no rule, no suggestions.
  const own = applyOutcome(row, { kind: "category", category_id: "c-rent" });
  expect([own.triage_source, own.rule, own.shortlist]).toEqual([
    "manual",
    null,
    [],
  ]);
});

test("puts an entry's month back from its snapshot", () => {
  const row = txn({
    id: "a",
    effective_date: "2026-07-12",
    counts_in_month: "2026-05",
    counts_in_source: "manual",
    counted_elsewhere: true,
  });
  const restored = applySnapshot(
    row,
    { ...snapshot, id: "a", counts_in_month: null, counts_in_source: null },
    [],
    undefined,
    "2026-07",
  );
  expect(restored.counts_in_month).toBe("2026-07");
  expect(restored.counts_in_source).toBeNull();
  expect(restored.counted_elsewhere).toBe(false);
});

test("a snapshot's own month comes back, and counts as elsewhere in another list", () => {
  const row = txn({ id: "a", effective_date: "2026-07-12" });
  const restored = applySnapshot(
    row,
    {
      ...snapshot,
      id: "a",
      counts_in_month: "2026-05-01",
      counts_in_source: "rule",
    },
    [],
    undefined,
    "2026-07",
  );
  expect(restored.counts_in_month).toBe("2026-05");
  expect(restored.counts_in_source).toBe("rule");
  expect(restored.counted_elsewhere).toBe(true);
});
