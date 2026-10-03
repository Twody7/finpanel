import { matchText, normalise } from "./normalise";

test("mirrors the server's normalisation", () => {
  expect(normalise("Ella Mäkinen-CRDT-6.97-r31dt")).toBe("ella makinen crdt");
  expect(normalise("  FARMÁCIA  Silva, Lda. ")).toBe("farmacia silva lda");
  expect(normalise("20260927 / 0001234")).toBe("");
  expect(matchText("  1234 ", "EDP Comercial")).toBe("edp comercial");
});
