import { test, expect, type Page } from "@playwright/test";

// Drives the Net worth page against the real stack: a thing owned added from the page's own
// Add, Total following it while Liquid stays put, its value updated, then deleted. Then Home,
// whose band leads with Net worth.
//
// It runs in its own project ("networth" in playwright.config.ts), after the specs that add
// accounts and before investments, in serial: each step builds on the one before. The figures
// before the flat come from the instance the earlier specs built, read from the API, so the
// spec asserts on the difference the flat makes, whatever the accounts hold.
test.describe.configure({ mode: "serial" });
// finpanel's days run on UTC: the dialogs' default day is `items.today()`, UTC too, and the
// browser keeps UTC so the days the spec types agree with it.
test.use({ timezoneId: "UTC" });

const FLAT = "Hillside flat";

type Figures = { total: string; liquid: string };

/** Today's Total and Liquid, as the API says them (decimal strings). */
async function figures(page: Page): Promise<Figures> {
  const response = await page.request.get("/api/v1/networth");
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as Figures;
  return { total: body.total, liquid: body.liquid };
}

/** An amount in ten-thousandths, the API's own scale, so the sums are exact. */
function units(amount: string): bigint {
  const negative = amount.startsWith("-");
  const [whole = "0", fraction = ""] = amount.replace(/^-/, "").split(".");
  const value =
    BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0").slice(0, 4));
  return negative ? -value : value;
}

const plus = (amount: string, whole: number) =>
  units(amount) + BigInt(whole) * 10_000n;

/**
 * The figure as the page shows it, in any grouping and decimal separator (the household's
 * number format decides them): 153456.78 matches "€153,456.78" and "153 456,78 €". Rounded to
 * cents as the page rounds, half away from zero.
 */
function shown(value: bigint): RegExp {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const cents = (abs + 50n) / 100n;
  const whole = (cents / 100n).toString();
  const fraction = (cents % 100n).toString().padStart(2, "0");
  const groups: string[] = [];
  for (let end = whole.length; end > 0; end -= 3)
    groups.unshift(whole.slice(Math.max(0, end - 3), end));
  const digits = `${groups.join("\\D?")}\\D${fraction}`;
  // Not the tail of a longer number: no digit right before or after it.
  return new RegExp(`${negative ? "[-−]\\D*" : ""}(?<!\\d)${digits}(?!\\d)`);
}

/** A headline figure on the Net worth page: the value beside its term. */
function figure(page: Page, label: "Total" | "Liquid") {
  const band = page.getByRole("region", { name: "Net worth figures" });
  // A <dt> takes no accessible name from its text, so it is found by that text; Total's may
  // carry the left-out ⓘ after it.
  const term = band
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${label}`) });
  return term.locator("xpath=following-sibling::dd[1]");
}

const itemsCard = (page: Page) =>
  page.getByRole("region", { name: "Assets and debts" });
const flatLine = (page: Page) =>
  itemsCard(page).getByRole("listitem").filter({ hasText: FLAT });

let before: Figures;

test("opens Net worth from the nav and adds a property: Total rises, Liquid stays", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Net worth" })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Net worth" }),
  ).toBeVisible();

  before = await figures(page);

  await itemsCard(page).getByRole("button", { name: "Add" }).click();
  const dialog = page.getByRole("dialog", { name: "Add asset or debt" });
  await expect(dialog.getByRole("radio", { name: "Asset" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await dialog.getByRole("radio", { name: "Property" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill(FLAT);
  await dialog.getByLabel("Value", { exact: true }).fill("150000");
  const added = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/v1\/networth\/items$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  expect((await added).ok()).toBe(true);
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText(`${FLAT} added`)).toBeVisible();

  await expect(flatLine(page)).toContainText("Property");
  await expect(flatLine(page)).toContainText(shown(150_000_0000n));

  const after = await figures(page);
  expect(units(after.total)).toBe(plus(before.total, 150_000));
  expect(units(after.liquid)).toBe(units(before.liquid));
  await expect(figure(page, "Total")).toContainText(shown(units(after.total)));
  await expect(figure(page, "Liquid")).toContainText(
    shown(units(before.liquid)),
  );
});

test("Update value: Total follows the flat's new value", async ({ page }) => {
  await page.goto("/net-worth");
  await flatLine(page)
    .getByRole("button", { name: `Update value of ${FLAT}` })
    .click();
  const dialog = page.getByRole("dialog", { name: `Update ${FLAT}` });
  await dialog.getByLabel("Value", { exact: true }).fill("160000");
  await dialog.getByRole("button", { name: "Update", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText(`${FLAT} updated`)).toBeVisible();

  await expect(flatLine(page)).toContainText(shown(160_000_0000n));
  const after = await figures(page);
  expect(units(after.total)).toBe(plus(before.total, 160_000));
  expect(units(after.liquid)).toBe(units(before.liquid));
  await expect(figure(page, "Total")).toContainText(shown(units(after.total)));
});

test("Delete takes the flat and its value out of the figures", async ({
  page,
}) => {
  await page.goto("/net-worth");
  await flatLine(page)
    .getByRole("button", { name: `More for ${FLAT}` })
    .click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: `Delete ${FLAT}?` });
  const deleted = page.waitForResponse(
    (r) =>
      r.request().method() === "DELETE" &&
      /\/api\/v1\/networth\/items\//.test(r.url()),
  );
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await deleted).ok()).toBe(true);
  await expect(confirm).not.toBeVisible();
  await expect(page.getByText(`${FLAT} deleted`)).toBeVisible();
  await expect(flatLine(page)).toHaveCount(0);

  const after = await figures(page);
  expect(units(after.total)).toBe(units(before.total));
  expect(units(after.liquid)).toBe(units(before.liquid));
});

test("Home shows Liquid then Net worth, each linking to the page", async ({
  page,
}) => {
  await page.goto("/");
  const money = page.getByRole("region", { name: "Money now" });
  const terms = money.getByRole("term");
  const liquid = terms.filter({ hasText: /^Liquid/ });
  const total = terms.filter({ hasText: /^Net worth/ });
  await expect(liquid).toBeVisible();
  await expect(total).toBeVisible();
  // Liquid comes first: the owner reads it before Net worth.
  const order = await terms.allTextContents();
  expect(order.findIndex((t) => t.startsWith("Liquid"))).toBeLessThan(
    order.findIndex((t) => t.startsWith("Net worth")),
  );
  for (const [term, name] of [
    [liquid, "Liquid"],
    [total, "Net worth"],
  ] as const)
    await expect(term.getByRole("link", { name, exact: true })).toHaveAttribute(
      "href",
      "/net-worth",
    );
  // Cash available is still there.
  await expect(terms.filter({ hasText: /^Cash available/ })).toBeVisible();
});
