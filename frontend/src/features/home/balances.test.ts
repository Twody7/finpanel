import { accountFixture } from "@/features/investments/fixtures";
import { householdAccounts, totalsByCurrency } from "./balances";

const current = accountFixture({
  id: "a-current",
  kind: "bank",
  manual_kind: null,
  display_name: "Current account",
  balance: { ...accountFixture().balance!, amount: "1000.0000" },
});
const juniors = accountFixture({
  id: "a-junior",
  display_name: "Junior savings",
  owner_child_id: "c-1",
  balance: { ...accountFixture().balance!, amount: "2000.0000" },
});

test("Cash available leaves out a child's account", () => {
  expect(totalsByCurrency([current, juniors])).toEqual([
    { currency: "EUR", total: "1000.0000", count: 1 },
  ]);
  expect(householdAccounts([current, juniors])).toEqual([current]);
});
