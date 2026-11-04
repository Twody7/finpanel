import { BILL, txn } from "../fixtures";
import type { Rule } from "../api";
import { canLinkBill } from "./canLinkBill";

const rule = (o: Partial<Rule> = {}) =>
  ({ id: "r1", is_recurring: false, ...o }) as Rule;
const out = (o = {}) => txn({ amount: "-10.0000", ...o });

test("a booked money-out entry with no rule qualifies when a bill exists", () => {
  expect(canLinkBill(out(), [BILL], undefined)).toBe(true);
});

test.each([
  ["no bills", out(), []],
  ["money in", out({ amount: "10.0000" }), [BILL]],
  ["pending", out({ status: "pending" }), [BILL]],
  ["a transfer", out({ classification: "transfer" }), [BILL]],
  ["a pair", out({ transfer_peer: "t9" }), [BILL]],
  ["excluded", out({ classification: "excluded" }), [BILL]],
])("is false for %s", (_n, row, bills) => {
  expect(canLinkBill(row, bills, [])).toBe(false);
});

test("an entry with a rule waits for the rules, and is refused when that rule is a bill", () => {
  const row = out({ rule: { id: "r1", pattern: "x", label: null } });
  expect(canLinkBill(row, [BILL], undefined)).toBe(false);
  expect(canLinkBill(row, [BILL], [rule({ is_recurring: true })])).toBe(false);
  expect(canLinkBill(row, [BILL], [rule()])).toBe(true);
});
