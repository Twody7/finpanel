import {
  directionAndAmount,
  parseAmount,
  parseUnsigned,
  signedAmount,
} from "./amountInput";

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

test("an unsigned field refuses a typed sign, and reads the rest like parseAmount", () => {
  expect(parseUnsigned("3,5")).toBe("3.50");
  expect(parseUnsigned(" 12 ")).toBe("12.00");
  expect(parseUnsigned("-3.50")).toBeNull();
  expect(parseUnsigned("+3.50")).toBeNull();
  expect(parseUnsigned(" −3")).toBeNull();
  expect(parseUnsigned("0")).toBeNull();
  expect(parseUnsigned("")).toBeNull();
});

test("a direction and an unsigned amount make the signed value, and split back", () => {
  expect(signedAmount("out", "3.50")).toBe("-3.50");
  expect(signedAmount("in", "50.00")).toBe("50.00");
  expect(directionAndAmount("-3.5000")).toEqual({
    direction: "out",
    amount: "3.50",
  });
  expect(directionAndAmount("50.1250")).toEqual({
    direction: "in",
    amount: "50.125",
  });
});
