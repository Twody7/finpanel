import { settingsFixture } from "./fixtures";
import {
  draftErrors,
  draftTotal,
  hasRole,
  isDirty,
  pct,
  savedDraft,
  shareGap,
  shareSliderValue,
  toRoleBody,
} from "./roleDraft";

const accounts = settingsFixture().accounts;
const byId = (id: string) => accounts.find((a) => a.account_id === id)!;
const roled = (id: string) => {
  const a = byId(id);
  if (!hasRole(a)) throw new Error(`${id} has no role`);
  return a;
};

test("what is left of 100% is one rule: under, exactly full, over", () => {
  expect(shareGap("85.0000")).toEqual({ kind: "left", value: "15" });
  expect(shareGap("100")).toEqual({ kind: "full", value: "0" });
  expect(shareGap("112.5000")).toEqual({ kind: "over", value: "12.5" });
  // Off the 5% grid, nothing is rounded.
  expect(shareGap("66.67")).toEqual({ kind: "left", value: "33.33" });
});

test("the slider sits at the share rounded to the nearest 5, half up, or at 0", () => {
  expect(shareSliderValue("33.33")).toBe("35");
  expect(shareSliderValue("32.4")).toBe("30");
  expect(shareSliderValue("12.5")).toBe("15");
  expect(shareSliderValue("12")).toBe("10");
  expect(shareSliderValue(" 40 ")).toBe("40");
  expect(shareSliderValue("100.00")).toBe("100");
  expect(shareSliderValue("")).toBe("0");
  expect(shareSliderValue("abc")).toBe("0");
  expect(shareSliderValue("120")).toBe("0");
});

test("a draft becomes the body the API takes, with the account's stored role", () => {
  const joint = roled("a-joint");
  expect(
    toRoleBody(joint, { ...savedDraft(joint), buffer: " 150.50 " }),
  ).toEqual({ role: "everyday", buffer: "150.50" });
  const crypto = roled("a-crypto");
  expect(toRoleBody(crypto, savedDraft(crypto))).toEqual({
    role: "investing",
    share: "25.00",
    match_text: "CRYPTO X",
  });
  // A draft holds only the fields: the role always comes from what is stored.
  expect(Object.keys(savedDraft(crypto)).sort()).toEqual([
    "buffer",
    "match",
    "share",
  ]);
});

test("bad amounts and shares are named by field; a share from the slider is fine", () => {
  const broker = byId("a-broker");
  expect(draftErrors(broker, { ...savedDraft(broker), share: "120" })).toEqual({
    share: "admin.plan.accounts.shareInvalid",
  });
  expect(draftErrors(broker, { ...savedDraft(broker), share: "55" })).toEqual(
    {},
  );
  const joint = byId("a-joint");
  expect(draftErrors(joint, { ...savedDraft(joint), buffer: "1e3" })).toEqual({
    buffer: "admin.plan.accounts.amountInvalid",
  });
});

test("a stored share off the 5% grid is not an unsaved change", () => {
  const odd = { ...byId("a-broker"), share: "33.33" };
  expect(isDirty(odd, savedDraft(odd))).toBe(false);
  expect(pct("33.30")).toBe("33.3");
});

test("a draft is unsaved only when the role's own fields change", () => {
  const joint = byId("a-joint");
  expect(isDirty(joint, savedDraft(joint))).toBe(false);
  // A share typed for an everyday account is not one of its fields.
  expect(isDirty(joint, { ...savedDraft(joint), share: "40" })).toBe(false);
  expect(isDirty(joint, { ...savedDraft(joint), buffer: "120" })).toBe(true);
  const broker = byId("a-broker");
  expect(isDirty(broker, { ...savedDraft(broker), buffer: "5" })).toBe(false);
  expect(isDirty(broker, { ...savedDraft(broker), share: "30" })).toBe(true);
});

test("the shares total counts only destinations in the plan's currency", () => {
  const withTravel = accounts.map((a) =>
    a.account_id === "a-travel"
      ? { ...a, role: "savings" as const, share: "40.00" }
      : a,
  );
  expect(draftTotal(withTravel, {})).toBe("100.0000");
  expect(
    draftTotal(withTravel, {
      "a-broker": { ...savedDraft(byId("a-broker")), share: "10" },
    }),
  ).toBe("85.0000");
});

test("a Kraken destination says what transfers to it look like, as one tracked by hand does", () => {
  // Kraken has no incoming entries to match: its line is ticked by the money leaving (Ruling 106).
  const kraken = { ...roled("a-crypto"), kind: "exchange" as const };
  expect(
    toRoleBody(kraken, { ...savedDraft(kraken), match: " KRAKEN " }),
  ).toEqual({
    role: "investing",
    share: "25.00",
    match_text: "KRAKEN",
  });
  expect(isDirty(kraken, { ...savedDraft(kraken), match: "KRAKEN" })).toBe(
    true,
  );
  // A bank takes none: its own incoming entry is matched.
  const bank = { ...roled("a-crypto"), kind: "bank" as const };
  expect(toRoleBody(bank, savedDraft(bank))).not.toHaveProperty("match_text");
});
