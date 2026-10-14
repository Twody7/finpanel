import { planAccountFixture } from "@/features/plan/fixtures";
import { accountsToOffer } from "./newAccounts";
import type { Account } from "./useAccounts";

const acct = (
  id: string,
  connection_id: string | null,
  archived_at: string | null = null,
) => ({ id, connection_id, archived_at }) as Account;

test("a connection's accounts without a role are offered one; the rest are not", () => {
  const roles = new Map([
    [
      "b2",
      planAccountFixture({ account_id: "b2", role: "savings", share: "50.00" }),
    ],
    ["b3", planAccountFixture({ account_id: "b3" })],
  ]);
  const accounts = [
    acct("b1", "c1"), // new, not listed by the plan yet: offered
    acct("b2", "c1"), // a reconnect's account that has a role: not offered
    acct("b3", "c1"), // listed with no role: offered
    acct("b4", "c2"), // another connection
    acct("b5", "c1", "2026-09-01T00:00:00Z"), // archived
    acct("m1", null),
  ];
  expect(accountsToOffer(accounts, "c1", roles)).toEqual(["b1", "b3"]);
});

test("nothing is offered for a connection with no accounts here", () => {
  expect(accountsToOffer([acct("m1", null)], "c9", new Map())).toEqual([]);
});
