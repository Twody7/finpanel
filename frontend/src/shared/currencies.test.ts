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

// This used to feed English in and check English out, so it passed under both the right
// and the wrong implementation and pinned nothing about which locale actually drives it.
test("a currency name follows the UI language, not the household locale", () => {
  expect(currencyLabel("USD", "en")).toBe("USD — US Dollar");
  expect(currencyLabel("EUR", "en")).toBe("EUR — Euro");
});

test("an unrecognised locale falls back to the bare code", () => {
  expect(currencyLabel("EUR", "not a locale!!")).toBe("EUR");
});
