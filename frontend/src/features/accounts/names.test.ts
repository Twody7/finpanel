import { bankName, isRenamed } from "./names";

test("only a bank account has a bank's name to show beside the household's", () => {
  const named = {
    display_name: "Kraken 2",
    provider_name: "Kraken",
    product: null,
  };
  expect(bankName({ ...named, kind: "bank" })).toBe("Kraken");
  expect(isRenamed({ ...named, kind: "bank" })).toBe(true);
  // Kraken's card already says Kraken; a manual account has no bank.
  expect(bankName({ ...named, kind: "exchange" })).toBeNull();
  expect(isRenamed({ ...named, kind: "exchange" })).toBe(false);
  expect(bankName({ ...named, kind: "manual" })).toBeNull();
});
