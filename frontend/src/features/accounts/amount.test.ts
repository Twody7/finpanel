import { amountForInput } from "./amount";

test.each([
  ["2300.0000", "2300.00"],
  ["0.1234", "0.1234"],
  ["-12.5000", "-12.50"],
  ["5.1200", "5.12"],
  ["5.1230", "5.123"],
  ["7", "7.00"],
  ["7.5", "7.50"],
])("%s is shown as %s", (stored, shown) => {
  expect(amountForInput(stored)).toBe(shown);
});
