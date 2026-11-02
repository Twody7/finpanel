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

test("Cash available counts a Kraken account's cash like any other balance", () => {
  const kraken = accountFixture({
    id: "a-kraken",
    kind: "exchange",
    manual_kind: null,
    provider_name: "Kraken",
    display_name: "Kraken",
    balance: {
      ...accountFixture().balance!,
      amount: "250.5000",
      balance_type: "provider",
      source: "provider",
    },
  });
  expect(totalsByCurrency([current, kraken])).toEqual([
    { currency: "EUR", total: "1250.5000", count: 2 },
  ]);
});
