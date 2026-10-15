import { txn } from "../fixtures";
import { rawText } from "./rawText";

test("the bank's text is kept when it says more than the description", () => {
  expect(
    rawText(
      txn({
        description: "Corner Bakery",
        remittance_information: "  CARD 0042 CORNER BAKERY  ",
      }),
    ),
  ).toBe("CARD 0042 CORNER BAKERY");
});

test("nothing when it is missing, blank, or the description again", () => {
  expect(rawText(txn({ remittance_information: null }))).toBeUndefined();
  expect(rawText(txn({ remittance_information: "   " }))).toBeUndefined();
  expect(
    rawText(
      txn({ description: "Bookshop", remittance_information: " BOOKSHOP " }),
    ),
  ).toBeUndefined();
});
