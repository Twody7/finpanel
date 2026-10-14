import i18n from "@/shared/i18n";
import { formatMoney } from "@/shared/format";
import { ruleName, ruleTitle } from "./ruleName";

const t = i18n.t.bind(i18n);

test("a rule is named by its name, else by what it matches", () => {
  expect(ruleName({ pattern: "bluebird lettings", label: "Flat rent" })).toBe(
    "Flat rent",
  );
  expect(ruleName({ pattern: "bluebird lettings", label: null })).toBe(
    "bluebird lettings",
  );
  expect(ruleName({ pattern: "bluebird lettings", label: "  " })).toBe(
    "bluebird lettings",
  );
  expect(ruleName({ pattern: "bluebird lettings" })).toBe("bluebird lettings");
});

test("a rule's title adds its amount only when it has no name", () => {
  const amount = { value: "-9.9900", currency: "EUR" };
  expect(ruleTitle({ pattern: "streamly", amount }, "en-GB", t)).toBe(
    `streamly at ${formatMoney("-9.9900", "EUR", "en-GB", { signDisplay: "exceptZero" })}`,
  );
  expect(
    ruleTitle(
      { pattern: "streamly", label: "Films subscription", amount },
      "en-GB",
      t,
    ),
  ).toBe("Films subscription");
  expect(ruleTitle({ pattern: "streamly", amount: null }, "en-GB", t)).toBe(
    "streamly",
  );
});
