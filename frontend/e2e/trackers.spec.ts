import { test, expect, type Page } from "@playwright/test";

// Drives custom trackers against the real stack: a money-out tracker ("Cabin build") made in
// Admin with a category, an everyday entry categorised into it from Expenses (it shows
// "Not counted" and leaves the month's total), the tracker page's Spent and entry, then the
// spending switched on under a household category, whose Expenses total takes it in.
//
// It runs last but for the restore (project "trackers" in playwright.config.ts) and in
// serial, on its own invented cash account: it adds an account and entries to the shared
// instance, and each step builds on the one before.
test.describe.configure({ mode: "serial" });
// finpanel's days run on UTC; the browser keeps UTC so the month the spec types agrees.
test.use({ timezoneId: "UTC" });

const TRACKER = "Cabin build";
const TRACKER_CATEGORY = "Timber";
const HOUSEHOLD_CATEGORY = "Cabin upkeep";
const ACCOUNT = "Trackers spec cash";
const BUILD_ENTRY = "Timber merchant";
const UPKEEP_ENTRY = "Cabin broom";

let householdCategoryId = "";
// Expenses' spent for the month before the tracker takes part: earlier specs add entries too.
let baseline = 0;

const now = new Date();
const MONTH = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
// The 1st of this month: never in the future, always in the month the spec reads.
const DAY = `${MONTH}-01`;

async function csrf(page: Page): Promise<string> {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrf_token: string };
  return session.csrf_token;
}

async function spent(page: Page): Promise<number> {
  const res = await page.request.get(`/api/v1/expenses/summary?month=${MONTH}`);
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { spent: string };
  return Number(body.spent);
}

test("seeds a cash account, a household category and two entries", async ({
  page,
}) => {
  const headers = { "X-CSRF-Token": await csrf(page) };
  const category = await page.request.post("/api/v1/categories", {
    headers,
    data: {
      name: HOUSEHOLD_CATEGORY,
      emoji: "🧹",
      kind: "expense",
      is_utility: false,
    },
  });
  expect(category.ok()).toBe(true);
  const { id: categoryId } = (await category.json()) as { id: string };
  householdCategoryId = categoryId;
  const account = await page.request.post("/api/v1/accounts", {
    headers,
    data: {
      display_name: ACCOUNT,
      manual_kind: "cash",
      currency: "EUR",
      amount: "1000.00",
    },
  });
  expect(account.ok()).toBe(true);
  const { id: accountId } = (await account.json()) as { id: string };
  const upkeep = await page.request.post("/api/v1/transactions", {
    headers,
    data: {
      account_id: accountId,
      effective_date: DAY,
      amount: "-30.00",
      description: UPKEEP_ENTRY,
      category_id: categoryId,
    },
  });
  expect(upkeep.ok()).toBe(true);
  const build = await page.request.post("/api/v1/transactions", {
    headers,
    data: {
      account_id: accountId,
      effective_date: DAY,
      amount: "-200.00",
      description: BUILD_ENTRY,
    },
  });
  expect(build.ok()).toBe(true);
});

test("adds the tracker and its category in Admin", async ({ page }) => {
  await page.goto("/admin/trackers");
  await page.getByRole("button", { name: "Add tracker" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add a tracker" });
  await dialog.getByLabel("Name", { exact: true }).fill(TRACKER);
  await dialog.getByRole("radio", { name: "Money out" }).click();
  await dialog.getByRole("button", { name: "Add tracker" }).click();
  await expect(dialog).not.toBeVisible();

  await page.getByRole("button", { name: "Add category" }).first().click();
  await page.getByLabel("New category name").fill(TRACKER_CATEGORY);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator(`input[value="${TRACKER_CATEGORY}"]`),
  ).toBeVisible();
});

test("categorising an everyday entry into it shows Not counted and keeps it out of the total", async ({
  page,
}) => {
  baseline = await spent(page);
  await page.goto(`/expenses?month=${MONTH}&view=all`);
  const row = page.getByRole("row", { name: new RegExp(BUILD_ENTRY) });
  await row.getByRole("combobox").click();
  await page
    .getByRole("listbox")
    .getByRole("option", { name: new RegExp(TRACKER_CATEGORY) })
    .click();
  await expect(row).toContainText("Not counted");
  expect(await spent(page)).toBeCloseTo(baseline, 2);
});

test("the tracker page shows Spent and the entry", async ({ page }) => {
  await page.goto("/admin/trackers");
  await page
    .locator("main")
    .getByRole("link", { name: new RegExp(TRACKER) })
    .first()
    .click();
  await page.getByRole("link", { name: "Open page" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: TRACKER }),
  ).toBeVisible();
  await expect(page.getByText("Spent", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("200.00").first()).toBeVisible();
  await expect(page.getByText(BUILD_ENTRY)).toBeVisible();
});

test("counting its spending under a household category adds it to that category's total", async ({
  page,
}) => {
  await page.goto("/admin/trackers");
  await page
    .locator("main")
    .getByRole("link", { name: new RegExp(TRACKER) })
    .first()
    .click();
  await page
    .getByRole("switch", { name: "Count its spending in household Expenses" })
    .click();
  await page
    .getByLabel("Under", { exact: true })
    .selectOption({ label: `🧹 ${HOUSEHOLD_CATEGORY}` });
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(await spent(page)).toBeCloseTo(baseline + 200, 2);
  const res = await page.request.get(`/api/v1/expenses/summary?month=${MONTH}`);
  const body = (await res.json()) as {
    categories: { category_id: string; total: string }[];
  };
  const upkeep = body.categories.find(
    (c) => c.category_id === householdCategoryId,
  );
  expect(Number(upkeep?.total)).toBeCloseTo(-230, 2);
});
