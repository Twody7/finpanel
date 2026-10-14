import { settingsFixture } from "./fixtures";
import {
  draftErrors,
  isDirty,
  othersShareTotal,
  pct,
  savedDraft,
  shareGap,
  shareSliderValue,
  shareTotalHint,
  toRoleBody,
} from "./roleDraft";

const accounts = settingsFixture().accounts;
const byId = (id: string) => accounts.find((a) => a.account_id === id)!;

test("the other destinations' saved shares add up without the account itself", () => {
  // Saving 50, Broker 25, Crypto 25.
  expect(othersShareTotal(accounts, "a-saving")).toBe("50.0000");
  expect(othersShareTotal(accounts, "a-joint")).toBe("100.0000");
});

test("what is left of 100% is one rule: under, exactly full, over", () => {
  expect(shareGap("85.0000")).toEqual({ kind: "left", value: "15" });
  expect(shareGap("100")).toEqual({ kind: "full", value: "0" });
  expect(shareGap("112.5000")).toEqual({ kind: "over", value: "12.5" });
  // Off the 5% grid, nothing is rounded.
  expect(shareGap("66.67")).toEqual({ kind: "left", value: "33.33" });
});

test("the share hint says what is left, full, or over", () => {
  expect(shareTotalHint("85.0000")).toEqual({
    key: "admin.plan.accounts.shareLeft",
    values: { left: "15" },
  });
  expect(shareTotalHint("100")).toEqual({
    key: "admin.plan.accounts.shareFull",
    values: {},
  });
  expect(shareTotalHint("112.5000")).toEqual({
    key: "admin.plan.accounts.shareOver",
    values: { over: "12.5" },
  });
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

test("a draft becomes the body the API takes, and Not in the routine removes the role", () => {
  const joint = byId("a-joint");
  expect(
    toRoleBody(joint, { ...savedDraft(joint), buffer: " 150.50 " }),
  ).toEqual({ role: "everyday", buffer: "150.50" });
  const crypto = byId("a-crypto");
  expect(toRoleBody(crypto, savedDraft(crypto))).toEqual({
    role: "investing",
    share: "25.00",
    match_text: "CRYPTO X",
  });
  const saving = byId("a-saving");
  expect(
    toRoleBody(saving, { ...savedDraft(saving), role: "none" }),
  ).toBeNull();
});

test("bad amounts and shares are named by field; a share from the slider is fine", () => {
  const broker = savedDraft(byId("a-broker"));
  expect(draftErrors({ ...broker, share: "120" })).toEqual({
    share: "admin.plan.accounts.shareInvalid",
  });
  expect(draftErrors({ ...broker, share: "55" })).toEqual({});
  expect(
    draftErrors({ ...savedDraft(byId("a-joint")), buffer: "1e3" }),
  ).toEqual({
    buffer: "admin.plan.accounts.amountInvalid",
  });
});

test("a stored share off the 5% grid is not an unsaved change", () => {
  const odd = { ...byId("a-broker"), share: "33.33" };
  expect(isDirty(odd, savedDraft(odd))).toBe(false);
  expect(pct("33.30")).toBe("33.3");
});
