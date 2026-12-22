import { test, expect, type Page } from "@playwright/test";

// Guided tours against the real stack. The saved session belongs to a person with tours off
// (setup-and-login.spec.ts stopped them), so this spec turns them on through the API first
// and back off at the end, leaving no overlay for the specs that run after it.
test.describe.configure({ mode: "serial" });

async function csrf(page: Page): Promise<string> {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrf_token: string };
  return session.csrf_token;
}

async function setTours(page: Page, off: boolean) {
  const res = await page.request.put("/api/v1/auth/tours", {
    data: { off },
    headers: { "X-CSRF-Token": await csrf(page) },
  });
  expect(res.ok()).toBeTruthy();
}

async function markSeen(page: Page, tour: string) {
  const res = await page.request.put(`/api/v1/auth/tours/${tour}`, {
    headers: { "X-CSRF-Token": await csrf(page) },
  });
  expect(res.ok()).toBeTruthy();
}

// Each test turns tours on itself, so none depends on another having run first.
test.beforeEach(async ({ page }) => {
  await setTours(page, false);
});

test.afterAll(async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: "e2e/user-storage-state.json",
  });
  try {
    const page = await ctx.newPage();
    await setTours(page, true);
  } catch (e) {
    throw new Error(
      `tours.spec.ts could not switch tours back off: later specs may meet an overlay (${String(e)})`,
    );
  } finally {
    await ctx.close();
  }
});

test("a first visit offers the tour; Start, Next, a click step, then End tour is not offered again", async ({
  page,
}) => {
  await page.goto("/expenses");
  const opening = page.getByRole("dialog", { name: "Expenses tour" });
  await expect(opening).toBeVisible();
  await opening.getByRole("button", { name: "Start" }).click();

  const card = page.getByRole("dialog", { name: "Expenses tour" });
  const step = (name: string) => card.getByRole("heading", { name });
  await expect(step("One month at a time")).toBeVisible();
  await card.getByRole("button", { name: "Next" }).click();
  // "Bring in entries" shows only while the month has none, which depends on what the specs
  // before left: take either path, then the Overview tab's card.
  const bringIn = step("Bring in entries");
  const overview = step("Overview");
  await expect(bringIn.or(overview)).toBeVisible();
  if (await bringIn.isVisible()) {
    await card.getByRole("button", { name: "Next" }).click();
  }
  await expect(overview).toBeVisible();

  // A click step: the person presses the tab itself.
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(step("Rules")).toBeVisible();

  // Reload only once the tour is stored as seen, or the page can offer it again.
  const seen = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      r.url().endsWith("/api/v1/auth/tours/expenses"),
  );
  await page
    .getByRole("dialog", { name: "Expenses tour" })
    .getByRole("button", { name: "End tour" })
    .click();
  await expect(step("Rules")).toBeHidden();
  expect((await seen).ok()).toBe(true);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Expenses" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Expenses tour" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "End tour" })).toHaveCount(0);
});

test("the account menu replays the page's tour from its first step", async ({
  page,
}) => {
  // Seen already, so no opening card comes first, whether or not the test above ran.
  await markSeen(page, "expenses");
  await page.goto("/expenses");
  await expect(page.getByRole("heading", { name: "Expenses" })).toBeVisible();
  // A seen tour is never offered in the page's header: the account menu replays it.
  await expect(
    page.getByRole("button", { name: "Show me around" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("button", { name: "Expenses tour" }).click();
  // A replay skips the opening card and lands on the first step.
  const card = page.getByRole("dialog", { name: "Expenses tour" });
  await expect(
    card.getByRole("heading", { name: "One month at a time" }),
  ).toBeVisible();
  await expect(card.getByText(/^1 of \d+$/)).toBeVisible();
  await card.getByRole("button", { name: "End tour" }).click();
  await expect(card).toBeHidden();
});

test("the account menu's Welcome tour starts the welcome", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  // Nothing opened by itself: what shows next is the replay's doing.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("button", { name: "Welcome tour" }).click();
  const card = page.getByRole("dialog", { name: "Welcome tour" });
  await expect(card.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(card.getByText(/^1 of \d+$/)).toBeVisible();
});
