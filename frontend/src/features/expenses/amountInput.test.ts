import { parseAmount } from "./amountInput";

test("reads an amount the way people type it, by string", () => {
  expect(parseAmount("-9.99")).toBe("-9.99");
  expect(parseAmount("9,5")).toBe("9.50");
  expect(parseAmount(" −12 ")).toBe("-12.00");
  expect(parseAmount("+3")).toBe("3.00");
  expect(parseAmount("007.10")).toBe("7.10");
});

test("refuses what is not one amount in cents", () => {
  expect(parseAmount("0")).toBeNull();
  expect(parseAmount("-0.00")).toBeNull();
  expect(parseAmount("1.234,56")).toBeNull();
  expect(parseAmount("9.999")).toBeNull();
  expect(parseAmount("abc")).toBeNull();
  expect(parseAmount("")).toBeNull();
});
