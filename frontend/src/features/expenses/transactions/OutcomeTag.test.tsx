import i18n from "@/shared/i18n";
import { txn } from "../fixtures";
import { setByWords } from "./OutcomeTag";

const t = i18n.t.bind(i18n);

test("an entry the plan categorised reads like a transfer match", () => {
  const words = setByWords(txn({ triage_source: "plan" }), t);
  expect(words).toEqual({
    description: "Matched by the monthly plan",
    tooltip: "Matched by the monthly plan",
    cell: "Matched by the monthly plan",
  });
});

test("a pending entry has no setter", () => {
  expect(
    setByWords(txn({ triage_source: "plan", status: "pending" }), t),
  ).toBeNull();
});
