import { CURRENCIES, currencyLabel } from "./currencies";

test("the shared currency list holds the household's supported codes", () => {
  expect(CURRENCIES).toEqual([
    "EUR",
    "USD",
    "GBP",
    "CHF",
    "SEK",
    "NOK",
    "DKK",
    "PLN",
    "CZK",
    "BRL",
  ]);
});

test("a currency label reads as the code followed by its localized name", () => {
  expect(currencyLabel("EUR", "en-US")).toBe("EUR — Euro");
  expect(currencyLabel("USD", "en-GB")).toBe("USD — US Dollar");
});

test("an unrecognised locale falls back to the bare code", () => {
  expect(currencyLabel("EUR", "not a locale!!")).toBe("EUR");
});
