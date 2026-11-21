import { test, expect, type Page } from "@playwright/test";

// Drives the Utilities page against the real stack: an expense category marked Utility with a
// unit in Admin, its tab on the page, a reading typed into a past month that holds a payment,
// and the price per unit that follows. The payment is seeded through the API (a cash account
// and one entry by hand sorted into the category), as networth.spec.ts seeds its data.
//
// It runs in its own project ("utilities" in playwright.config.ts), after the specs that
// assert on accounts, Home and Investments: it adds an account and an entry.
test.describe.configure({ mode: "serial" });
// finpanel's days run on UTC; the browser keeps UTC so the month the spec types agrees.
test.use({ timezoneId: "UTC" });

const CATEGORY = "Lantern oil";
const UNIT = "kWh";
const ACCOUNT = "Utilities spec cash";

// The 15th of last month, in UTC, and its month's name as the table labels it.
const now = new Date();
const past = new Date(
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15),
);
const PAST_DAY = past.toISOString().slice(0, 10);
const PAST_YEAR = past.getUTCFullYear();
const PAST_MONTH = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
}).format(past);

async function csrf(page: Page): Promise<string> {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrf_token: string };
  return session.csrf_token;
}

test("seeds a category and a 50.00 payment sorted into it last month", async ({
  page,
}) => {
  const headers = { "X-CSRF-Token": await csrf(page) };
  const category = await page.request.post("/api/v1/categories", {
    headers,
    data: { name: CATEGORY, emoji: "🏮", kind: "expense", is_utility: false },
  });
  expect(category.ok()).toBe(true);
  const { id: categoryId } = (await category.json()) as { id: string };
  const account = await page.request.post("/api/v1/accounts", {
    headers,
    data: {
      display_name: ACCOUNT,
      manual_kind: "cash",
      currency: "EUR",
      amount: "500.00",
    },
  });
  expect(account.ok()).toBe(true);
  const { id: accountId } = (await account.json()) as { id: string };
  const entry = await page.request.post("/api/v1/transactions", {
    headers,
    data: {
      account_id: accountId,
      effective_date: PAST_DAY,
      amount: "-50.00",
      description: "Lantern oil refill",
      category_id: categoryId,
    },
  });
  expect(entry.ok()).toBe(true);
});

test("marks the category a utility and gives it a unit in Admin", async ({
  page,
}) => {
  await page.goto("/admin/categories");
  // The name sits in an input, so the row is found by that input's value.
  const row = page.locator("tr", {
    has: page.locator(`input[value="${CATEGORY}"]`),
  });
  await row.getByRole("switch", { name: "Utility", exact: true }).click();
  const unit = page.getByLabel(`Unit for ${CATEGORY}`);
  await expect(unit).toBeVisible();
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      /\/api\/v1\/categories\//.test(r.url()),
  );
  await unit.fill(UNIT);
  await unit.blur();
  expect((await saved).ok()).toBe(true);
  await expect(unit).toHaveValue(UNIT);
});

test("a unit, a reading and the price per unit", async ({ page }) => {
  await page.goto(`/utilities?year=${PAST_YEAR}`);
  const tab = page.getByRole("tab", { name: new RegExp(CATEGORY) });
  await expect(tab).toBeVisible();
  await tab.click();

  const used = page.getByLabel(`Used in ${PAST_MONTH}, ${UNIT}`);
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() !== "GET" && /\/api\/v1\/utilities/.test(r.url()),
  );
  await used.fill("250");
  await used.press("Enter");
  expect((await saved).ok()).toBe(true);

  // 50.00 paid over 250 is 0.2000 a unit, to four decimals whatever the number format.
  // The table lays months across or down by width: either way its figures are in the one
  // region.
  const table = page.getByRole("region", { name: "By month" });
  await expect(table).toContainText(/0[.,]2000/);

  // The summary opens on the latest month with a reading.
  const band = page.getByRole("region", { name: "Summary" });
  await expect(band).toContainText(/250\s*kWh/);
  await expect(band).toContainText(/0[.,]2000/);
});
