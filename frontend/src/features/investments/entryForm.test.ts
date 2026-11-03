import {
  addUnits,
  adjustDelta,
  checkChildUnits,
  checkEditUnits,
  checkOwnerRow,
  checkUnits,
  childrenSum,
  compareUnits,
  isUpcoming,
  nextUtcMidnight,
  ownerDelta,
  parseNumber,
  plainUnits,
  subUnits,
  validateTrade,
} from "./entryForm";

describe("parseNumber", () => {
  test("reads a point or a comma as the decimal mark, exactly", () => {
    expect(parseNumber("2", "en-GB")).toEqual({ value: "2" });
    expect(parseNumber(" 0.5 ", "en-GB")).toEqual({ value: "0.5" });
    expect(parseNumber("0,5", "en-GB")).toEqual({ value: "0.5" });
    expect(parseNumber("0,123", "pt-PT")).toEqual({ value: "0.123" });
    expect(parseNumber("007.25", "en-GB")).toEqual({ value: "7.25" });
    // Ten decimals survive, digit for digit.
    expect(parseNumber("0.0000000001", "en-GB")).toEqual({
      value: "0.0000000001",
    });
  });

  test("says what is wrong: empty, not a number, or too many decimals", () => {
    expect(parseNumber("  ", "en-GB")).toEqual({ problem: "empty" });
    expect(parseNumber("abc", "en-GB")).toEqual({ problem: "invalid" });
    expect(parseNumber("-2", "en-GB")).toEqual({ problem: "invalid" });
    expect(parseNumber("1.2.3", "en-GB")).toEqual({ problem: "invalid" });
    expect(parseNumber("0.00000000001", "en-GB")).toEqual({
      problem: "decimals",
    });
    expect(parseNumber("1.23456", "en-GB", 4)).toEqual({ problem: "decimals" });
  });

  test("refuses the household's thousands separator rather than misread it", () => {
    // In English "1,234" is a thousand, in Portuguese "1.234" is: neither is 1.234 units.
    expect(parseNumber("1,234", "en-GB")).toEqual({ problem: "invalid" });
    expect(parseNumber("1.234", "pt-PT")).toEqual({ problem: "invalid" });
    // The household's own decimal mark is never doubted.
    expect(parseNumber("1.234", "en-GB")).toEqual({ value: "1.234" });
    expect(parseNumber("1,234", "pt-PT")).toEqual({ value: "1.234" });
    // A leading zero can't be a thousand.
    expect(parseNumber("0,001", "en-GB")).toEqual({ value: "0.001" });
  });
});

test("unit arithmetic is exact at ten decimals and trims trailing zeros", () => {
  expect(addUnits("12.0000000000", "2")).toBe("14");
  expect(subUnits("0.9936000000", "0.9936")).toBe("0");
  expect(addUnits("0.1", "0.2")).toBe("0.3");
  expect(subUnits("1", "0.0000000001")).toBe("0.9999999999");
  expect(compareUnits("2", "12.0000000000")).toBe(-1);
  expect(compareUnits("12", "12.0000000000")).toBe(0);
  expect(plainUnits("96.5000000000")).toBe("96.5");
});

test("Edit units sends the change: the new total less what is held, or what is added or taken off", () => {
  expect(adjustDelta("set", "1", "0.9936000000")).toBe("0.0064");
  expect(adjustDelta("set", "0", "0.9936000000")).toBe("-0.9936");
  expect(adjustDelta("add", "0.01", "0.9936000000")).toBe("0.01");
  expect(adjustDelta("take", "0.5", "0.9936000000")).toBe("-0.5");
});

test("a day is upcoming when it is after the UTC date", () => {
  // 01:30 local in UTC+2 is still the day before in UTC.
  const now = new Date("2026-10-24T23:30:00Z");
  expect(isUpcoming("2026-10-25", now)).toBe(true);
  expect(isUpcoming("2026-10-24", now)).toBe(false);
  expect(nextUtcMidnight(now).toISOString()).toBe("2026-10-25T00:00:00.000Z");
});

describe("validateTrade", () => {
  const ctx = {
    type: "buy" as const,
    locale: "en-GB",
    today: "2026-10-24",
  };
  const ok = { units: "2", day: "2026-10-24", price: "", fees: "" };

  test("a buy needs units; the date, price and fees have their own rules", () => {
    expect(validateTrade(ok, ctx)).toEqual({});
    expect(validateTrade({ ...ok, units: "" }, ctx)).toEqual({
      units: { key: "investments.form.errors.unitsBuyEmpty" },
    });
    expect(validateTrade({ ...ok, units: "0" }, ctx).units).toEqual({
      key: "investments.form.errors.unitsInvalid",
    });
    expect(validateTrade({ ...ok, units: "0.12345678901" }, ctx).units).toEqual(
      { key: "investments.form.errors.unitsDecimals" },
    );
    expect(validateTrade({ ...ok, day: "" }, ctx).day).toEqual({
      key: "investments.form.errors.dayEmpty",
    });
    expect(validateTrade({ ...ok, day: "2026-10-25" }, ctx).day).toEqual({
      key: "investments.form.errors.dayFuture",
    });
    expect(validateTrade({ ...ok, price: "0" }, ctx).price).toEqual({
      key: "investments.form.errors.price",
    });
    expect(validateTrade({ ...ok, price: "1", fees: "x" }, ctx).fees).toEqual({
      key: "investments.form.errors.fees",
    });
  });

  test("fees without a price is refused on submit only", () => {
    const values = { ...ok, fees: "1.50" };
    expect(validateTrade(values, ctx)).toEqual({});
    expect(validateTrade(values, { ...ctx, submit: true }).fees).toEqual({
      key: "investments.form.errors.feesNeedPrice",
    });
  });

  test("a sale takes at most what is held at the account", () => {
    const held = { units: "12.0000000000", label: "12", account: "Broker One" };
    const sold = { ...ctx, type: "sell" as const, held };
    expect(validateTrade({ ...ok, units: "" }, sold).units).toEqual({
      key: "investments.form.errors.unitsSellEmpty",
    });
    expect(validateTrade({ ...ok, units: "12" }, sold)).toEqual({});
    expect(validateTrade({ ...ok, units: "12.5" }, sold).units).toEqual({
      key: "investments.form.errors.unitsAboveHeld",
      values: { units: "12", account: "Broker One" },
    });
  });
});

test("Edit units checks each mode in its own words", () => {
  const held = { units: "0.9936000000", label: "0.9936", account: "Wallet" };
  const ctx = { locale: "en-GB", held };
  expect(checkEditUnits("set", "", ctx)).toEqual({
    key: "investments.form.errors.setInvalid",
  });
  expect(checkEditUnits("set", "0", ctx)).toBeUndefined();
  expect(checkEditUnits("set", "0.9936", ctx)).toEqual({
    key: "investments.form.errors.setSame",
  });
  expect(checkEditUnits("add", "0", ctx)).toEqual({
    key: "investments.form.errors.addInvalid",
  });
  expect(checkEditUnits("take", "", ctx)).toEqual({
    key: "investments.form.errors.takeInvalid",
  });
  expect(checkEditUnits("take", "1", ctx)).toEqual({
    key: "investments.form.errors.takeAboveHeld",
    values: { units: "0.9936", account: "Wallet" },
  });
  expect(checkEditUnits("take", "0.9936", ctx)).toBeUndefined();
  expect(checkEditUnits("add", "0.12345678901", ctx)).toEqual({
    key: "investments.form.errors.unitsDecimals",
  });
});

describe("the For <name> fields", () => {
  const ctx = (units: string | null, sum: string) => ({
    locale: "en-GB",
    units,
    label: units ?? "",
    sum,
  });
  test("empty is 0 and needs nothing", () => {
    expect(checkChildUnits("", ctx("8", "0"))).toBeUndefined();
    expect(checkChildUnits("  ", ctx(null, "0"))).toBeUndefined();
  });
  test("a figure must read as units", () => {
    expect(checkChildUnits("abc", ctx("8", "0"))?.key).toBe(
      "investments.form.errors.childUnitsInvalid",
    );
    expect(checkChildUnits("-1", ctx("8", "0"))?.key).toBe(
      "investments.form.errors.childUnitsInvalid",
    );
    expect(checkChildUnits("0.12345678901", ctx("8", "0"))?.key).toBe(
      "investments.form.errors.unitsDecimals",
    );
    // A zero is a valid "none for this child".
    expect(checkChildUnits("0", ctx("8", "0"))).toBeUndefined();
  });
  test("one child above the buy, then the children together", () => {
    expect(checkChildUnits("9", ctx("8", "9"))).toEqual({
      key: "investments.form.errors.childUnitsAbove",
      values: { units: "8" },
    });
    expect(checkChildUnits("6", ctx("8", "9"))).toEqual({
      key: "investments.form.errors.childrenUnitsAbove",
      values: { units: "8" },
    });
    expect(checkChildUnits("6", ctx("8", "8"))).toBeUndefined();
    // Units not valid yet: only the figure itself is checked.
    expect(checkChildUnits("9", ctx(null, "9"))).toBeUndefined();
  });
  test("the sum counts what parses, never through a float", () => {
    expect(childrenSum(["0.1", "0.2", "", "x"], "en-GB")).toBe("0.3");
    expect(childrenSum(["6", "2,5"], "pt-PT")).toBe("8.5");
  });
});

test("a child's sale above what they hold names them", () => {
  expect(
    checkUnits("7", {
      type: "sell",
      locale: "en-GB",
      today: "2026-10-24",
      held: { units: "6", label: "6", account: "Broker A", owner: "Mira" },
    }),
  ).toEqual({
    key: "investments.form.errors.unitsAboveHeldChild",
    values: { name: "Mira", units: "6", account: "Broker A" },
  });
});

describe("Edit units shared with children: a row", () => {
  const held = (units: string, owner?: string) => ({
    locale: "en-GB",
    held: { units, label: units, account: "Broker One", owner },
  });

  test("Set wants a number, zero included", () => {
    expect(checkOwnerRow("set", "", held("2"))?.key).toBe(
      "investments.form.errors.ownerSetInvalid",
    );
    expect(checkOwnerRow("set", "abc", held("2"))?.key).toBe(
      "investments.form.errors.ownerSetInvalid",
    );
    expect(checkOwnerRow("set", "0", held("2"))).toBeUndefined();
    // Left as it opened: nothing changes, which is no problem on its own.
    expect(checkOwnerRow("set", "2", held("2"))).toBeUndefined();
    expect(checkOwnerRow("set", "0.00000000001", held("2"))?.key).toBe(
      "investments.form.errors.unitsDecimals",
    );
  });

  test("Add and Take off leave an empty row alone and take at most what is held", () => {
    expect(checkOwnerRow("add", "", held("2"))).toBeUndefined();
    expect(checkOwnerRow("take", " ", held("2"))).toBeUndefined();
    expect(checkOwnerRow("add", "0", held("2"))?.key).toBe(
      "investments.form.errors.addInvalid",
    );
    expect(checkOwnerRow("take", "x", held("2"))?.key).toBe(
      "investments.form.errors.takeInvalid",
    );
    expect(checkOwnerRow("take", "3", held("2"))?.key).toBe(
      "investments.form.errors.takeAboveHeld",
    );
    expect(checkOwnerRow("take", "3", held("2", "Mira"))).toEqual({
      key: "investments.form.errors.takeAboveHeldChild",
      values: { name: "Mira", units: "2", account: "Broker One" },
    });
  });

  test("the change each row says", () => {
    expect(ownerDelta("set", "8", "10", "en-GB")).toBe("-2");
    expect(ownerDelta("set", "", "10", "en-GB")).toBe("0");
    expect(ownerDelta("add", "0.5", "3", "en-GB")).toBe("0.5");
    expect(ownerDelta("take", "1", "3", "en-GB")).toBe("-1");
    expect(ownerDelta("add", "", "3", "en-GB")).toBe("0");
  });
});
