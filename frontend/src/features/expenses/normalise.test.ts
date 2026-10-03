import { matchText, normalise } from "./normalise";

test("mirrors the server's normalisation", () => {
  expect(normalise("Ella Mäkinen-CRDT-6.97-r31dt")).toBe("ella makinen");
  expect(normalise("  FARMÁCIA  Silva, Lda. ")).toBe("farmacia silva lda");
  expect(normalise("20260927 / 0001234")).toBe("");
  expect(matchText("  1234 ", "EDP Comercial")).toBe("edp comercial");
});

test("drops the bank's credit and debit codes, only as whole words", () => {
  expect(normalise("Onni Nieminen CRDT mpqbc")).toBe("onni nieminen mpqbc");
  expect(normalise("dbit Corner Grocer")).toBe("corner grocer");
  expect(normalise("Crdtx Dbits")).toBe("crdtx dbits");
  expect(matchText("CRDT", "EDP Comercial")).toBe("edp comercial");
});
