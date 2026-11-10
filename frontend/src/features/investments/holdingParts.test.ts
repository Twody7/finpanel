import { accountFixture } from "./fixtures";
import { eligibleAccounts } from "./holdingParts";

const wallet = accountFixture({
  id: "a-wallet",
  display_name: "Cold wallet",
  manual_kind: "crypto_wallet",
  balance: null,
});
const accounts = [
  accountFixture({
    id: "a-bank",
    kind: "bank",
    manual_kind: null,
    display_name: "Main bank",
  }),
  accountFixture({
    id: "a-other",
    manual_kind: "other",
    display_name: "Apple jar",
  }),
  wallet,
  accountFixture(),
];
const names = (kind?: string) =>
  eligibleAccounts(accounts, undefined, kind).map((a) => a.display_name);

test("a crypto wallet is offered for a coin only, ranked with broker and exchange cash", () => {
  expect(names("crypto")).toEqual([
    "Broker One",
    "Cold wallet",
    "Apple jar",
    "Main bank",
  ]);
  for (const kind of ["etf", "stock", "fund", "other", undefined])
    expect(names(kind)).toEqual(["Broker One", "Apple jar", "Main bank"]);
});
